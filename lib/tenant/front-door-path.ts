/**
 * The path of the front door (ADR-0024): people sign their own organization up at
 * https://{host}/start, and everything that page needs is below it, because the rest of that host is
 * usually another site's. The app's scripts and styles carry the same prefix on every host
 * (`assetPrefix` in next.config.ts). That is fixed in a build, so this is no setting.
 */
export const FRONT_DOOR_PATH = "/start";
