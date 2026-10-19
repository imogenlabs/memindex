import episodes from "./episodes.json";
import { SITE_URL } from "./seo";

export const EPISODES = episodes;
export type Episode = (typeof EPISODES)[number];
export const PILOT = EPISODES[0];
export const CLOUD_EPISODE = EPISODES[9];

export function videoObject(episode: Episode) {
  if (!episode.video) {
    return {
      "@context": "https://schema.org",
      "@type": "ImageObject",
      name: episode.title,
      description: episode.description,
      contentUrl: `${SITE_URL}${episode.poster}`,
    };
  }
  return {
    "@context": "https://schema.org",
    "@type": "VideoObject",
    name: episode.title,
    description: episode.description,
    thumbnailUrl: `${SITE_URL}${episode.poster}`,
    contentUrl: `${SITE_URL}${episode.video}`,
    uploadDate: episode.uploadDate,
    duration: `PT${episode.durationSeconds}S`,
  };
}
