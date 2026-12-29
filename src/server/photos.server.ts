import { env } from "cloudflare:workers";

/** The R2 bucket that holds receipt photos and thumbnails. */
export const photoBucket = (): R2Bucket => env.PHOTOS;
