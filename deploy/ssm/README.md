# Environment settings in AWS SSM Parameter Store

All backend settings (keys, passwords, URLs) live in AWS Systems Manager Parameter Store, one per key:

```
/salonox/dev/<KEY>     dev.salonox.com    (devteaminstance)
/salonox/qa/<KEY>      qa.salonox.com     (devteaminstance)
/salonox/prod/<KEY>    www.salonox.com    (SalonoX instance)
```

Every deploy writes them into `/home/ubuntu/salonox/<env>/.env` (the file docker-compose already reads) and checks
`required-keys.txt` first. If a required key (one the backend can't start without) is missing, the deploy stops and
the running containers are left alone. Keys marked `?` there only produce a warning.
The app code does not change: it still reads environment variables.

Cost: nothing. Standard parameters and the AWS-managed `aws/ssm` encryption key are free.

## Everyday use

Run from a laptop with an admin AWS profile, or on a server. Values are typed hidden and never printed.

| Task | Command |
|---|---|
| See what an environment has | `python3 deploy/ssm/ssm_env.py list qa` |
| Keys one environment has and another doesn't | `python3 deploy/ssm/ssm_env.py compare dev qa` |
| Add or change a key | `python3 deploy/ssm/ssm_env.py set qa RAZORPAY_KEY_SECRET` |
| Add from a pipe/file | `cat key.txt \| python3 deploy/ssm/ssm_env.py set qa SOME_KEY --stdin` |
| Remove a key | `python3 deploy/ssm/ssm_env.py delete qa OLD_KEY` |
| Use the change now (on that server) | `python3 /home/ubuntu/salonox/bin/ssm_env.py apply qa` |

Otherwise a change takes effect on the next deploy. The AWS console works too: Systems Manager → Parameter Store →
Create parameter, name `/salonox/qa/KEY`, type **SecureString**.

Multi-line values and values containing `'` can't go in a `.env` file; the tool refuses them.

## One-time setup

1. **Permissions.** Replace `ACCOUNT_ID` in `iam/*.json` with the AWS account id, then in IAM:
   - Create a role for EC2 with `iam/server-read-prod.json` and attach it to the **SalonoX** instance
     (EC2 → instance → Actions → Security → Modify IAM role). It can read `/salonox/prod/*` only.
   - Same with `iam/server-read-devqa.json` for **devteaminstance** (reads `/salonox/dev/*` and `/salonox/qa/*`).
   - Give `iam/admin-manage.json` to the people who manage settings.
   - The servers also pull images from ECR, so the instance role needs `AmazonEC2ContainerRegistryReadOnly` as well.
     On each server, `aws sts get-caller-identity` shows which identity it uses. If it shows an IAM user (access keys in
     `~/.aws/credentials`), move to the instance role and delete those keys.

2. **Import the current `.env` files** (on each server, as an admin; dry run first, nothing is saved without `--apply`):
   ```
   python3 /home/ubuntu/salonox/bin/ssm_env.py import dev /home/ubuntu/salonox/dev/.env
   python3 /home/ubuntu/salonox/bin/ssm_env.py import dev /home/ubuntu/salonox/dev/.env --apply
   ```
   Repeat for `qa` (devteaminstance) and `prod` (SalonoX). Then `list <env>` should say all required keys are present.

3. **Deploy.** Until an environment has parameters, or while the server can't read SSM yet (no IAM permission, no
   credentials), the deploy keeps its existing `.env` and only checks it. So merging this changes nothing until you
   import.
   Once it has them, SSM is the source of truth and a hand edit to `.env` is overwritten on the next deploy.

4. **Clean up** old copies of secrets on the servers (`.env.bak*`). The tool keeps one `.env.prev` for rollback.

## Rollback

`.env.prev` next to each `.env` is the previous version. `cp .env.prev .env && docker-compose up -d --force-recreate salonox-backend`.
In SSM every change is versioned: Parameter Store → the key → History.
