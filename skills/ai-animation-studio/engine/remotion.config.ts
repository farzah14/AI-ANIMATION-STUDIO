import fs from 'node:fs';
import {Config} from '@remotion/cli/config';

let renderCfg: {jpegQuality?: number; gl?: 'angle' | 'swiftshader' | 'egl' | 'vulkan'} = {};
try {
  if (fs.existsSync('src/render-config.json')) {
    renderCfg = JSON.parse(fs.readFileSync('src/render-config.json', 'utf8'));
  }
} catch {
  // fall back to safe defaults
}

Config.setVideoImageFormat('jpeg');
Config.setJpegQuality(renderCfg.jpegQuality ?? 92);
Config.setOverwriteOutput(true);
Config.setChromiumOpenGlRenderer((process.env.STUDIO_GL as typeof renderCfg.gl) || renderCfg.gl || 'angle');
if (process.env.STUDIO_BROWSER) Config.setBrowserExecutable(process.env.STUDIO_BROWSER);
