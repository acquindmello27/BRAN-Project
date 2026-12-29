// Run-time settings, read from config.json next to the page. A plain static
// host serves the default file ("cloud" pairing service); the bundled Node
// server answers with its own built-in pairing service instead.
export interface SignalingServer {
  host: string;
  port: number;
  path: string;
  secure: boolean;
}

export interface AppConfig {
  /** Where the TV and phone find each other. null = the public PeerJS cloud. */
  signaling: SignalingServer | null;
  /** Address of the phone page, if it differs from where the TV page was loaded. */
  camUrl: string | null;
  iceServers: RTCIceServer[] | null;
}

interface RawConfig {
  signaling?: 'cloud' | 'self' | Partial<SignalingServer>;
  camUrl?: string;
  iceServers?: RTCIceServer[];
}

export async function loadConfig(): Promise<AppConfig> {
  let raw: RawConfig = {};
  try {
    const res = await fetch(new URL('./config.json', document.baseURI).href, { cache: 'no-store' });
    if (res.ok) raw = (await res.json()) as RawConfig;
  } catch {
    // No config file: use the defaults.
  }
  return resolveConfig(raw, window.location);
}

export function resolveConfig(raw: RawConfig, loc: { protocol: string; hostname: string; port: string }): AppConfig {
  const secure = loc.protocol === 'https:';
  const pagePort = loc.port ? Number(loc.port) : secure ? 443 : 80;
  let signaling: SignalingServer | null = null;
  if (raw.signaling === 'self') {
    signaling = { host: loc.hostname, port: pagePort, path: '/peerjs', secure };
  } else if (raw.signaling && typeof raw.signaling === 'object') {
    const s = raw.signaling;
    signaling = {
      host: s.host || loc.hostname,
      port: s.port || pagePort,
      path: s.path || '/peerjs',
      secure: typeof s.secure === 'boolean' ? s.secure : secure,
    };
  }
  return {
    signaling,
    camUrl: raw.camUrl || null,
    iceServers: Array.isArray(raw.iceServers) && raw.iceServers.length ? raw.iceServers : null,
  };
}
