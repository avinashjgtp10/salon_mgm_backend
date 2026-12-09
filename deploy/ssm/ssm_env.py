#!/usr/bin/env python3
"""
SalonOX environment settings in AWS SSM Parameter Store.

Every setting lives at /salonox/<env>/<KEY> (env = dev, qa or prod), stored as a SecureString.
The deploy renders them into the .env file docker-compose reads, so the app itself is unchanged.

  render  <env> <out-file> [--strict]   Write <out-file> from SSM and check the required keys (used by the deploy).
  apply   <env>                         On a server: render, then recreate the backend so it picks the change up.
  list    <env>                         Key names, version and last change. Never prints values.
  compare <envA> <envB>                 Keys that exist in one environment but not the other.
  set     <env> <KEY> [--stdin]         Add or change one key. Asks for the value without showing it.
  delete  <env> <KEY> [--yes]           Remove one key.
  import  <env> <env-file> [--apply]    Copy an existing .env into SSM. Dry run unless --apply.
  check   <env-file>                    Check a .env file has every required key.

Needs the AWS CLI and credentials (an instance role on servers; a profile on laptops: AWS_PROFILE=...).
Region: AWS_REGION, default us-east-1. Prefix: SSM_PREFIX, default /salonox.
Values are never printed, logged or passed on a command line.
"""
import getpass
import json
import os
import re
import subprocess
import sys
import tempfile

ENVS = ("dev", "qa", "prod")
KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
HERE = os.path.dirname(os.path.abspath(__file__))
REQUIRED_FILE = os.path.join(HERE, "required-keys.txt")
REGION = os.environ.get("AWS_REGION") or "us-east-1"
PREFIX_ROOT = (os.environ.get("SSM_PREFIX") or "/salonox").rstrip("/")
SALONOX_HOME = os.environ.get("SALONOX_HOME") or "/home/ubuntu/salonox"


class Fail(Exception):
    pass


# ── AWS ───────────────────────────────────────────────────────────────────────

def aws(*args, input_json=None):
    """Run the AWS CLI and return parsed JSON. With input_json, the request goes through a private temp file."""
    cmd = ["aws", "ssm", *args, "--region", REGION, "--output", "json"]
    path = None
    try:
        if input_json is not None:
            fd, path = tempfile.mkstemp(prefix="ssm-", suffix=".json")
            with os.fdopen(fd, "w") as f:
                json.dump(input_json, f)
            cmd += ["--cli-input-json", "file://" + path]
        res = subprocess.run(cmd, capture_output=True, text=True)
    except FileNotFoundError:
        raise Fail("The AWS CLI is not installed (command 'aws' not found).")
    finally:
        if path:
            os.remove(path)
    if res.returncode != 0:
        raise Fail("aws ssm %s failed: %s" % (args[0], res.stderr.strip()[:500]))
    return json.loads(res.stdout) if res.stdout.strip() else {}


def prefix(env):
    if env not in ENVS:
        raise Fail("Unknown environment '%s'. Use one of: %s" % (env, ", ".join(ENVS)))
    return "%s/%s/" % (PREFIX_ROOT, env)


def fetch(env):
    """{KEY: value} for one environment."""
    p = prefix(env)
    data = aws("get-parameters-by-path", "--path", p, "--recursive", "--with-decryption")
    out = {}
    for param in data.get("Parameters", []):
        key = param["Name"][len(p):]
        if not KEY_RE.match(key):
            raise Fail("Parameter %s is not a valid key name (use A-Z, 0-9 and _ directly under %s)" % (param["Name"], p))
        out[key] = param["Value"]
    return out


def describe(env):
    p = prefix(env)
    data = aws("describe-parameters", "--parameter-filters",
               "Key=Path,Option=Recursive,Values=" + p.rstrip("/"))
    return {d["Name"][len(p):]: d for d in data.get("Parameters", [])}


def check_key(key):
    if not KEY_RE.match(key):
        raise Fail("'%s' is not a valid key name: use letters, digits and _ (e.g. RAZORPAY_KEY_SECRET)" % key)


# ── .env files ────────────────────────────────────────────────────────────────

def parse_env_file(path, lenient=False):
    """Parse a .env file the way docker-compose reads env_file. lenient: skip lines it can't use instead of failing."""
    values = {}
    with open(path) as f:
        for n, raw in enumerate(f, 1):
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[7:].lstrip()
            key, sep, val = line.partition("=")
            key = key.strip()
            if not sep or not KEY_RE.match(key):
                if lenient:
                    print("WARNING: %s line %d ignored (not KEY=VALUE)" % (path, n))
                    continue
                raise Fail("%s line %d is not KEY=VALUE" % (path, n))
            val = val.strip()
            if len(val) >= 2 and val[0] == val[-1] == "'":
                val = val[1:-1]
            elif len(val) >= 2 and val[0] == val[-1] == '"':
                val = val[1:-1].replace("\\n", "\n").replace('\\"', '"').replace("\\\\", "\\")
            else:
                val = re.split(r"\s+#", val, maxsplit=1)[0].rstrip()
            values[key] = val
    return values


def read_key_list():
    """(required, recommended) from required-keys.txt. A line starting with '?' is recommended: warned about, not blocking."""
    required, recommended = [], []
    with open(REQUIRED_FILE) as f:
        for line in f:
            line = line.split("#", 1)[0].strip()
            if not line:
                continue
            target = recommended if line.startswith("?") else required
            line = line.lstrip("?").strip()
            check_key(line)
            target.append(line)
    return required, recommended


def required_keys():
    return read_key_list()[0]


def problems_with(values):
    """Blocking problems; also prints a warning for each recommended key that is missing."""
    required, recommended = read_key_list()
    probs = ["%s is missing or empty" % k for k in required if not values.get(k, "").strip()]
    key = values.get("AI_CREDENTIALS_KEY", "").strip()
    if key and len(key) < 32:
        probs.append("AI_CREDENTIALS_KEY must be at least 32 characters")
    missing = [k for k in recommended if not values.get(k, "").strip()]
    if missing:
        print("WARNING: recommended keys not set (the app starts, but these features won't work): %s" % ", ".join(missing))
    return probs


def write_env_file(values, out, env):
    for k, v in values.items():
        if "\n" in v or "'" in v:
            raise Fail("%s contains a newline or a single quote, which a .env file can't hold safely. Store it differently." % k)
    lines = ["# Written from AWS SSM %s by deploy/ssm/ssm_env.py. Edit in SSM, not here." % prefix(env)]
    # Single quotes: docker-compose takes the value literally (no $ interpolation, no inline comments).
    lines += ["%s='%s'" % (k, values[k]) for k in sorted(values)]
    directory = os.path.dirname(os.path.abspath(out))
    fd, tmp = tempfile.mkstemp(prefix=".env.ssm.", dir=directory)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write("\n".join(lines) + "\n")
        if os.path.exists(out):
            prev = out + ".prev"
            os.replace(out, prev)  # one previous copy, for a quick manual rollback
            os.chmod(prev, 0o600)
        os.replace(tmp, out)
    except BaseException:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise


# ── commands ──────────────────────────────────────────────────────────────────

def cmd_render(env, out, strict=False):
    try:
        values = fetch(env)
        reason = "no parameters under %s yet (run 'import' to move the .env into SSM)" % prefix(env)
    except Fail as e:
        # Before the AWS setup is done the server can't read SSM at all (no permission, no credentials). Without
        # --strict that must not block deploys: keep the existing file, exactly as deploys worked before.
        if strict:
            raise
        values, reason = {}, "could not read SSM (%s)" % e
    if not values:
        if strict:
            raise Fail("No parameters under %s" % prefix(env))
        if not os.path.exists(out):
            raise Fail("%s, and there is no existing %s to fall back to" % (reason, out))
        print("WARNING: %s; keeping the existing %s." % (reason, out))
        values = parse_env_file(out, lenient=True)
        probs = problems_with(values)
        if probs:
            raise Fail("Existing %s is not deployable:\n  - %s" % (out, "\n  - ".join(probs)))
        print("OK: existing file has all %d required keys." % len(required_keys()))
        return
    probs = problems_with(values)
    if probs:
        raise Fail("SSM %s is not deployable, nothing was written:\n  - %s" % (prefix(env), "\n  - ".join(probs)))
    write_env_file(values, out, env)
    print("OK: wrote %d keys from %s to %s" % (len(values), prefix(env), out))


def cmd_apply(env):
    folder = os.path.join(SALONOX_HOME, env)
    cmd_render(env, os.path.join(folder, ".env"), strict=True)
    res = subprocess.run(["docker-compose", "up", "-d", "--force-recreate", "salonox-backend"], cwd=folder)
    if res.returncode != 0:
        raise Fail("docker-compose failed; the previous file is %s/.env.prev" % folder)
    print("OK: %s backend recreated with the new settings." % env)


def cmd_list(env):
    params = describe(env)
    if not params:
        print("No keys under %s" % prefix(env))
        return
    req = set(required_keys())
    width = max(len(k) for k in params)
    for key in sorted(params):
        d = params[key]
        changed = str(d.get("LastModifiedDate", ""))[:19].replace("T", " ")
        print("%-*s  v%-3s %s  %s%s" % (width, key, d.get("Version", "?"), changed,
                                       d.get("LastModifiedUser", "").split("/")[-1], "  (required)" if key in req else ""))
    missing = sorted(req - set(params))
    print("\n%d keys." % len(params) + (" Missing required: %s" % ", ".join(missing) if missing else " All required keys present."))


def cmd_compare(a, b):
    ka, kb = set(describe(a)), set(describe(b))
    only_a, only_b = sorted(ka - kb), sorted(kb - ka)
    print("Only in %s (%d): %s" % (a, len(only_a), ", ".join(only_a) or "-"))
    print("Only in %s (%d): %s" % (b, len(only_b), ", ".join(only_b) or "-"))
    print("In both: %d" % len(ka & kb))


def put(env, key, value):
    check_key(key)
    if not value:
        raise Fail("Empty value for %s; use 'delete' to remove a key" % key)
    res = aws("put-parameter", input_json={"Name": prefix(env) + key, "Value": value,
                                            "Type": "SecureString", "Overwrite": True})
    return res.get("Version")


def cmd_set(env, key, from_stdin=False):
    check_key(key)
    if from_stdin:
        value = sys.stdin.read().rstrip("\n")
    else:
        value = getpass.getpass("Value for %s/%s (hidden): " % (env, key))
        if getpass.getpass("Again: ") != value:
            raise Fail("The two values differ; nothing saved")
    version = put(env, key, value)
    print("OK: %s%s saved (version %s). Takes effect on the next deploy, or run: ssm_env.py apply %s"
          % (prefix(env), key, version, env))


def cmd_delete(env, key, yes=False):
    check_key(key)
    if key in required_keys():
        print("WARNING: %s is required; deploys of %s will fail until it is set again." % (key, env))
    if not yes and input("Delete %s%s? Type 'yes': " % (prefix(env), key)).strip() != "yes":
        raise Fail("Cancelled")
    aws("delete-parameter", "--name", prefix(env) + key)
    print("OK: deleted %s%s. Takes effect on the next deploy, or run: ssm_env.py apply %s" % (prefix(env), key, env))


def cmd_import(env, path, apply=False):
    values = parse_env_file(path)
    current = fetch(env)
    empty = sorted(k for k in values if not values[k])
    new = sorted(k for k in values if k not in current and values[k])
    changed = sorted(k for k in values if k in current and values[k] and current[k] != values[k])
    same = sorted(k for k in values if k in current and current[k] == values[k])
    print("From %s into %s:" % (path, prefix(env)))
    print("  new      (%d): %s" % (len(new), ", ".join(new) or "-"))
    print("  changed  (%d): %s" % (len(changed), ", ".join(changed) or "-"))
    print("  same     (%d)" % len(same))
    print("  skipped, empty (%d): %s" % (len(empty), ", ".join(empty) or "-"))
    probs = problems_with({**current, **values})
    if probs:
        print("  after import still not deployable:\n    - " + "\n    - ".join(probs))
    if not apply:
        print("Dry run: nothing saved. Add --apply to save.")
        return
    todo = [k for k in new + changed if values[k]]
    for k in todo:
        put(env, k, values[k])
    print("OK: saved %d keys." % len(todo))


def cmd_check(path):
    probs = problems_with(parse_env_file(path))
    if probs:
        raise Fail("%s is not deployable:\n  - %s" % (path, "\n  - ".join(probs)))
    print("OK: %s has all %d required keys." % (path, len(required_keys())))


def main(argv):
    flags = {a for a in argv if a.startswith("--")}
    args = [a for a in argv if not a.startswith("--")]
    commands = {
        "render": (2, lambda a: cmd_render(a[0], a[1], "--strict" in flags)),
        "apply": (1, lambda a: cmd_apply(a[0])),
        "list": (1, lambda a: cmd_list(a[0])),
        "compare": (2, lambda a: cmd_compare(a[0], a[1])),
        "set": (2, lambda a: cmd_set(a[0], a[1], "--stdin" in flags)),
        "delete": (2, lambda a: cmd_delete(a[0], a[1], "--yes" in flags)),
        "import": (2, lambda a: cmd_import(a[0], a[1], "--apply" in flags)),
        "check": (1, lambda a: cmd_check(a[0])),
    }
    if not args or args[0] not in commands or len(args) - 1 != commands[args[0]][0]:
        print(__doc__.strip())
        return 2
    try:
        commands[args[0]][1](args[1:])
        return 0
    except Fail as e:
        print("ERROR: %s" % e, file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nCancelled", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
