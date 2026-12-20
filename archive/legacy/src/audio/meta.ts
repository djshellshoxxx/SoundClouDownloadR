import type { TrackRecord } from '../model/track';
import type { TagMeta } from './tag';

export interface TagSelection {
  title: boolean;
  artist: boolean;
  genre: boolean;
  description: boolean;
  urls: boolean;
  date: boolean;
  copyright: boolean;
  trackId: boolean;
}
export const ALL_TAGS_OFF: TagSelection = { title: false, artist: false, genre: false, description: false, urls: false, date: false, copyright: false, trackId: false };

/**
 * Map a track record to tag fields, honoring only the user's selection.
 * The original artist is kept distinct from the uploader (TAG-02): the uploader's profile URL is
 * written as the artist URL only when the uploader is (or stands in for) the artist.
 */
export function buildTagMeta(r: TrackRecord, sel: TagSelection): { meta: TagMeta; artistFallback: boolean; notes: string[] } {
  const meta: TagMeta = {};
  const notes: string[] = [];
  const original = r.originalArtist.value;
  const uploader = r.uploader.value;
  const artist = original ?? uploader;
  const artistFallback = original === null && uploader !== null;
  const uploaderIsArtist = original === null || (uploader !== null && original.toLowerCase() === uploader.toLowerCase());

  if (sel.title && r.title.value) meta.title = r.title.value;
  if (sel.artist && artist) meta.artist = artist;
  if (sel.genre && r.genre.value) meta.genre = r.genre.value;
  if (sel.description && r.description.value) meta.description = r.description.value;
  if (sel.date && r.createdAt.value) meta.date = r.createdAt.value.slice(0, 10);
  if (sel.copyright && r.license.value) meta.copyright = r.license.value;
  if (sel.trackId && r.trackId) meta.soundcloudTrackId = r.trackId;
  if (sel.urls) {
    meta.trackUrl = r.canonicalUrl;
    if (r.uploaderUrl.value) {
      if (uploaderIsArtist) meta.artistUrl = r.uploaderUrl.value;
      else notes.push('The uploader profile link was not written as the artist URL because the uploader is not the original artist.');
    }
  }
  return { meta, artistFallback, notes };
}
