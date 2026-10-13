/**
 * Player ABR build version — bump on ANY adaptive-bitrate logic change.
 * Surfaced in Stats-for-Nerds (local + admin pull) so a screenshot always
 * proves which battery is running. History:
 * - 3.0.0: pure-buffer 3.5-seg battery, guarded flush (memory + 20s floor),
 *   single-door LEVEL_SWITCHING guard, seek grace, single-bell 401.
 */
export const PLAYER_ABR_VERSION = "3.0.0";
