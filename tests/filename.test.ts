import { describe, expect, it } from 'vitest';
import { sanitizeDownloadFilename, suggestFilename } from '../src/audio/filename';

describe('safe default filename "Artist - Title.ext"', () => {
  it('uses artist and title', () => {
    expect(suggestFilename({ artist: 'Artist', title: 'Title' }, 'mp3')).toEqual({ filename: 'Artist - Title.mp3', artistFallback: false });
  });
  it('falls back to uploader and says so', () => {
    expect(suggestFilename({ artist: null, uploader: 'wolfie_og', title: 'T' }, 'flac')).toEqual({ filename: 'wolfie_og - T.flac', artistFallback: true });
  });
  it('removes forbidden characters, controls and collapses whitespace', () => {
    expect(suggestFilename({ artist: 'A/B\\C', title: 'x:y*z?"<>|\u0000\n  q' }, 'mp3').filename).toBe('A B C - x y z q.mp3');
  });
  it('preserves Unicode, trims dots, caps length', () => {
    expect(suggestFilename({ artist: '日本語', title: '..Tïtle..' }, 'mp3').filename).toBe('日本語 - Tïtle.mp3');
    const long = suggestFilename({ artist: 'a'.repeat(300), title: 'b'.repeat(300) }, 'mp3').filename;
    expect([...long].length).toBeLessThanOrEqual(130);
    expect(long.endsWith('.mp3')).toBe(true);
  });
  it('avoids reserved Windows names and empty names', () => {
    expect(suggestFilename({ artist: 'CON', title: 'NUL' }, 'mp3').filename).toBe('_CON - _NUL.mp3');
    expect(suggestFilename({ artist: null, title: 'LPT².notes' }, 'mp3').filename).toBe('_LPT².notes.mp3');
    expect(suggestFilename({ artist: null, title: null }, 'mp3').filename).toBe('track.mp3');
    expect(suggestFilename({ artist: null, title: 'Only' }, 'mp3').filename).toBe('Only.mp3');
  });
  it('sanitizes extension', () => {
    expect(suggestFilename({ artist: 'A', title: 'T' }, '../../x').filename).toBe('A - T.bin');
  });
});

describe('adapter download filenames', () => {
  it('strips path separators and protects reserved device names with extensions', () => {
    expect(sanitizeDownloadFilename('..\\..\\Track: Part 1.MP3')).toBe('Track Part 1.mp3');
    expect(sanitizeDownloadFilename('CON.notes.flac')).toBe('_CON.notes.flac');
  });

  it('preserves the extension within the UTF-8 filename limit', () => {
    const artist = '😀'.repeat(48);
    const title = '🎵'.repeat(48);
    const { filename } = suggestFilename({ artist, title }, 'flac');
    expect(filename.endsWith('.flac')).toBe(true);
    expect(new TextEncoder().encode(filename).length).toBeLessThanOrEqual(255);
    expect(filename).not.toContain('\uFFFD');
  });
});
