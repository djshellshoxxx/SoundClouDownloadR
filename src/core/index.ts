/**
 * Zero-DOM portable core barrel for SoundClouDownloadR.
 * Safe to import from browsers, Web Workers, Node.js, and CLIs without DOM/window globals.
 */
export * from '../model/result';
export * from '../model/track';
export * from '../url/normalize';
export * from '../source/import';
export * from '../rights/classify';
export * from '../rights/state-machine';
export * from '../quality/compare';
export * from '../export/json';
export * from '../adapters/oembed';
export * from '../adapters/metadata';
export * from '../adapters/media-fetch';
export * from '../adapters/link-resolve';
export * from '../io/stream';
export * from '../audio/bytes';
export * from '../audio/probe';
export * from '../audio/tag';
export * from '../audio/mp4-tag';
export * from '../audio/diagnostics';
export * from '../audio/image';
export * from '../audio/filename';
export * from '../audio/meta';
