/**
 * The clip record every later stage reads: the picker, the compatibility
 * check, and the merge all work from `ClipInfo` and nothing else.
 */

/** Display-matrix rotations, normalized into a quarter turn of [0, 360). */
export const ROTATIONS = [0, 90, 180, 270] as const;

export type Rotation = (typeof ROTATIONS)[number];

/** A clip ffprobe read successfully, with at least one video stream. */
export interface ReadableClip {
  readonly unreadable: false;

  /** Absolute path on disk. */
  readonly path: string;
  /** Basename, for display. */
  readonly filename: string;

  /**
   * Coded (unrotated) video stream dimensions. Together with `rotation` these
   * are the compatibility key — `displayWidth`/`displayHeight` never are.
   */
  readonly width: number;
  readonly height: number;
  readonly rotation: Rotation;

  /** Dimensions with `rotation` applied. For the picker's display only. */
  readonly displayWidth: number;
  readonly displayHeight: number;

  /**
   * Absent when ffprobe did not report the field. There is no sentinel: a
   * missing codec or pixel format must not compare equal to a real one that
   * happens to be spelled the same way.
   */
  readonly videoCodec?: string;
  readonly pixelFormat?: string;

  /**
   * Frame rates as the exact fractions ffprobe reports (`"30000/1001"`), not
   * rounded floats: `frameRate` is the declared rate (`r_frame_rate`) and
   * `averageFrameRate` the computed one (`avg_frame_rate`). They can diverge,
   * and either can be absent — ffprobe also emits `"0/0"` for a rate it holds
   * but could not compute, which is a different thing from not reporting one.
   */
  readonly frameRate?: string;
  readonly averageFrameRate?: string;

  /**
   * Audio fields are absent when the clip has no audio stream, and any single
   * one can be absent when ffprobe does not report it for a stream that exists.
   */
  readonly audioCodec?: string;
  readonly sampleRate?: number;
  readonly channelLayout?: string;

  /** Seconds, from the video stream, falling back to the container. */
  readonly duration?: number;

  /** True when the container carries venera's own output tag. */
  readonly isVeneraOutput: boolean;
}

/**
 * A file that could not be read: ffprobe exited non-zero, emitted output that
 * did not parse, or reported no video stream. It deliberately carries no
 * dimensions or codecs, so no consumer can read garbage off a failed probe.
 */
export interface UnreadableClip {
  readonly unreadable: true;
  readonly path: string;
  readonly filename: string;
  /** Human-readable explanation, safe to show in the picker. */
  readonly reason: string;
}

export type ClipInfo = ReadableClip | UnreadableClip;
