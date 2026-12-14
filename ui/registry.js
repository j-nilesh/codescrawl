import spectrum from "./visualizers/spectrum.js";
import scope from "./visualizers/scope.js";
import particles from "./visualizers/particles.js";
import plasma from "./visualizers/plasma.js";
import geometry from "./visualizers/geometry.js";
import tunnel from "./visualizers/tunnel.js";
import lcdGreen from "./themes/lcd-green.js";
import amberTerminal from "./themes/amber-terminal.js";
import iceCyan from "./themes/ice-cyan.js";
import synthwave from "./themes/synthwave.js";

export const visualizers = [spectrum, scope, particles, plasma, geometry, tunnel];
export const themes = [lcdGreen, amberTerminal, iceCyan, synthwave];
