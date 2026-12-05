// Avatar colours for the professional design: solid colours, initials in
// white or dark text. Deterministic per member id so a person keeps the
// same colour everywhere. No gradients.
export const AVATAR_COLORS: { bg: string; fg: string }[] = [
  { bg: '#0B4D2E', fg: '#FFFFFF' },
  { bg: '#DCE9DE', fg: '#0B4D2E' },
  { bg: '#E8EDE6', fg: '#14201A' },
  { bg: '#CBE0CE', fg: '#0B4D2E' },
  { bg: '#D9E4DC', fg: '#14201A' },
  { bg: '#BFD8C4', fg: '#0B4D2E' },
];

export const AVATAR_GRADIENTS: string[] = AVATAR_COLORS.map((c) => c.bg);
export const GROUP_GRADIENT = '#DCE9DE';

// Kept name for existing callers: returns a solid background colour now.
export function avatarGradient(id: number, isGroup: boolean): string {
  if (isGroup) return '#DCE9DE';
  return AVATAR_COLORS[((id % AVATAR_COLORS.length) + AVATAR_COLORS.length) % AVATAR_COLORS.length].bg;
}

export function avatarTextColor(id: number, isGroup: boolean): string {
  if (isGroup) return '#0B4D2E';
  return AVATAR_COLORS[((id % AVATAR_COLORS.length) + AVATAR_COLORS.length) % AVATAR_COLORS.length].fg;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
