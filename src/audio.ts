/**
 * Opt-in "volume falloff": scales the Twitch player's own volume (via its
 * documented setVolume API) with distance from the screen. This is not
 * positional audio; the stream audio stays inside the official player.
 */
export function falloffGain(distance: number): number {
  const near = 6, far = 24, floor = 0.15;
  if (distance <= near) return 1;
  if (distance >= far) return floor;
  return 1 - ((distance - near) / (far - near)) * (1 - floor);
}
