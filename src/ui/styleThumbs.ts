/**
 * The picture of each art style: the same scene drawn in every style, so the tiles
 * compare styles, not subjects. To use a real painting instead, replace the file.
 */

import anime from '../assets/styles/anime.svg';
import clay from '../assets/styles/clay.svg';
import comic from '../assets/styles/comic.svg';
import glass from '../assets/styles/glass.svg';
import impasto from '../assets/styles/impasto.svg';
import ink from '../assets/styles/ink.svg';
import lowpoly from '../assets/styles/lowpoly.svg';
import papercut from '../assets/styles/papercut.svg';
import pencil from '../assets/styles/pencil.svg';
import pixel from '../assets/styles/pixel.svg';
import toon3d from '../assets/styles/toon3d.svg';
import watercolor from '../assets/styles/watercolor.svg';
import type { StyleId } from '../render/palette';

export const STYLE_THUMBS: Record<StyleId, string> = {
  watercolor, impasto, ink, toon3d, clay, lowpoly, papercut, anime, comic, pixel, glass, pencil,
};
