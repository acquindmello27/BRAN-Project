// Room codes pair a phone with a TV. They are short enough to type by hand and
// avoid look-alike characters (no 0/O, 1/I/L).
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 5;

export function makeRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) code += ALPHABET[bytes[i] % ALPHABET.length];
  return code;
}

/** Cleans up typed or scanned input; returns '' unless it is a complete code. */
export function normalizeRoomCode(input: string | null | undefined): string {
  if (!input) return '';
  let code = '';
  for (const ch of input.toUpperCase()) {
    if (ALPHABET.indexOf(ch) >= 0) code += ch;
  }
  return code.length === ROOM_CODE_LENGTH ? code : '';
}

export function tvPeerId(room: string): string {
  return `motionarcade-tv-${room.toLowerCase()}`;
}

export function camPeerId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let id = '';
  for (let i = 0; i < bytes.length; i++) id += (bytes[i] % 36).toString(36);
  return `motionarcade-cam-${id}`;
}
