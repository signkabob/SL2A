/**
 * The picture of each art style: museum artworks (CC0, credited in the README) for the
 * traditional styles, and renders of one mountain lake for the others. 4:3, about 320 px wide.
 */

import anime from '../assets/styles/anime.webp';
import clay from '../assets/styles/clay.webp';
import comic from '../assets/styles/comic.webp';
import glass from '../assets/styles/glass.webp';
import impasto from '../assets/styles/impasto.webp';
import ink from '../assets/styles/ink.webp';
import lowpoly from '../assets/styles/lowpoly.webp';
import papercut from '../assets/styles/papercut.webp';
import pencil from '../assets/styles/pencil.webp';
import pixel from '../assets/styles/pixel.webp';
import render3d from '../assets/styles/render3d.webp';
import watercolor from '../assets/styles/watercolor.webp';
import type { StyleId } from '../render/palette';

export const STYLE_THUMBS: Record<StyleId, string> = {
  watercolor, impasto, ink, render3d, clay, lowpoly, papercut, anime, comic, pixel, glass, pencil,
};
