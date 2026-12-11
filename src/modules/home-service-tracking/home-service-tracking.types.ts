export type Actor = { userId: string; salonId: string; role: string };

/** One position reading as the phone reported it. */
export type LocationPing = {
  latitude: number;
  longitude: number;
  /** Metres of uncertainty, when the phone said. */
  accuracyM?: number | null;
  /** Degrees clockwise from true north. */
  headingDeg?: number | null;
  /** Metres per second. */
  speedMps?: number | null;
  /** When the phone took the reading. Defaults to arrival time. */
  recordedAt?: string | null;
};

export type StoredPing = {
  latitude: number;
  longitude: number;
  accuracyM: number | null;
  headingDeg: number | null;
  speedMps: number | null;
  recordedAt: string;
};

export type LiveLocation = {
  appointmentId: string;
  /** Null until the staff member's phone has sent its first ping. */
  latest: StoredPing | null;
  /** Oldest first, for drawing the path travelled so far. */
  trail: StoredPing[];
  staff: { userId: string | null; name: string | null };
  /** The client's confirmed pin, when there is one. */
  destination: { latitude: number; longitude: number } | null;
  /** Straight-line metres from the latest ping to the destination. */
  distanceM: number | null;
  /**
   * Whether the phone is still reporting. False once the booking is over, and
   * false when the newest ping is older than STALE_AFTER_MS — a phone that
   * lost signal or was closed must not look like one standing still.
   */
  isTracking: boolean;
  /** Why tracking is not running, for the viewer to say something useful. */
  stoppedReason: "finished" | "cancelled" | "no-pings" | "stale" | null;
};
