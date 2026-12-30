import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../src/shared/config';
import { ROOM_CODE_LENGTH, camPeerId, makeRoomCode, normalizeRoomCode, tvPeerId } from '../src/shared/room';

describe('room codes', () => {
  it('are short and avoid look-alike characters', () => {
    for (let i = 0; i < 200; i++) {
      const code = makeRoomCode();
      expect(code).toHaveLength(ROOM_CODE_LENGTH);
      expect(code).toMatch(/^[A-HJKMNP-Z2-9]+$/);
      expect(normalizeRoomCode(code)).toBe(code);
    }
  });

  it('forgive sloppy typing', () => {
    expect(normalizeRoomCode(' ab-c2 3 ')).toBe('ABC23');
    expect(normalizeRoomCode('#xy9z7')).toBe('XY9Z7');
  });

  it('reject anything that is not a whole code', () => {
    expect(normalizeRoomCode('ABC')).toBe('');
    expect(normalizeRoomCode('ABCDEFG')).toBe('');
    expect(normalizeRoomCode('ABC10')).toBe(''); // 1 and 0 are never used
    expect(normalizeRoomCode('')).toBe('');
    expect(normalizeRoomCode(null)).toBe('');
  });

  it('map to ids the pairing service accepts', () => {
    expect(tvPeerId('ABC23')).toBe('motionarcade-tv-abc23');
    expect(camPeerId()).toMatch(/^motionarcade-cam-[a-z0-9]{8}$/);
    expect(camPeerId()).not.toBe(camPeerId());
  });
});

describe('settings', () => {
  const https = { protocol: 'https:', hostname: 'example.github.io', port: '' };
  const lan = { protocol: 'http:', hostname: '192.168.1.20', port: '8080' };

  it('default to the public pairing service', () => {
    expect(resolveConfig({}, https)).toEqual({ signaling: null, camUrl: null, iceServers: null });
    expect(resolveConfig({ signaling: 'cloud' }, https).signaling).toBeNull();
  });

  it('find a pairing service on the same server as the page', () => {
    expect(resolveConfig({ signaling: 'self' }, lan).signaling).toEqual({
      host: '192.168.1.20',
      port: 8080,
      path: '/peerjs',
      secure: false,
    });
    expect(resolveConfig({ signaling: 'self' }, https).signaling).toEqual({
      host: 'example.github.io',
      port: 443,
      path: '/peerjs',
      secure: true,
    });
  });

  it('accept a pairing service somewhere else', () => {
    const cfg = resolveConfig({ signaling: { host: 'pair.example.com', port: 443, secure: true }, camUrl: 'https://x.example/cam.html' }, lan);
    expect(cfg.signaling).toEqual({ host: 'pair.example.com', port: 443, path: '/peerjs', secure: true });
    expect(cfg.camUrl).toBe('https://x.example/cam.html');
  });
});
