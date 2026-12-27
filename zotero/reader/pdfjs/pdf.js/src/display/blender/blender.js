import Color from "./color.js";

class Blender {
  constructor(ctx, theme) {
    this.ctx = ctx;
    this.styleCache = new Map();

    this.background = new Color(theme.background);
    this.foreground = new Color(theme.foreground);
    this.gradient = this.background.range(this.foreground);
    this.dark = this.background.lightness < this.foreground.lightness;
    this.forceInversion = !!theme.invertImages;

    this.fullPageImageDetected = false;

    // Backup original methods
    this.origFill = this.ctx.fill.bind(this.ctx);
    this.origFillRect = this.ctx.fillRect.bind(this.ctx);
    this.origStroke = this.ctx.stroke.bind(this.ctx);
    this.origStrokeRect = this.ctx.strokeRect.bind(this.ctx);
    this.origFillText = this.ctx.fillText.bind(this.ctx);
    this.origDrawImage = this.ctx.drawImage.bind(this.ctx);

    // Intercept style properties
    this.origFillStyle = this.interceptStyleProperty("fillStyle");
    this.origStrokeSyle = this.interceptStyleProperty("strokeStyle");

    // Wrap drawing APIs
    this.ctx.fill = (...args) => { this.origFill(...args); this.deleteCachedImage(); };
    this.ctx.fillRect = (...args) => { this.origFillRect(...args); this.deleteCachedImage(); };
    this.ctx.stroke = (...args) => { this.origStroke(...args); this.deleteCachedImage(); };
    this.ctx.strokeRect = (...args) => { this.origStrokeRect(...args); this.deleteCachedImage(); };

    this.ctx.fillText = (...args) => {
      if (typeof this.ctx.fillStyle !== "string") {
        return this.origFillText(...args);
      }
      this.ctx.save();
      this.updateTextStyle(args);
      let retVal = this.origFillText(...args);
      this.ctx.restore();
      return retVal;
    };

    this.ctx.drawImage = (...args) => this.customDrawImage(args);
  }

  interceptStyleProperty(prop) {
    const proto = Object.getPrototypeOf(this.ctx);
    const descriptor = Object.getOwnPropertyDescriptor(proto, prop);

    const { get: originalGet, set: originalSet } = descriptor;
    Object.defineProperty(this.ctx, prop, {
      get: () => originalGet.call(this.ctx),
      set: v => {
        originalSet.call(this.ctx, v);
        const currentVal = originalGet.call(this.ctx);
        originalSet.call(this.ctx, this.getCanvasStyle(currentVal));
      },
      configurable: true,
      enumerable: true,
    });

    return (val) => {
      originalSet.call(this.ctx, val);
    };
  }

  /**
   * Sets up fillStyle/strokeStyle interceptors on an external (group) context
   * so that calcStyle transforms text/shape colors within transparency groups.
   */
  interceptGroupStyles(ctx) {
    const proto = Object.getPrototypeOf(ctx);
    for (const prop of ["fillStyle", "strokeStyle"]) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, prop);
      const { get: originalGet, set: originalSet } = descriptor;
      Object.defineProperty(ctx, prop, {
        get: () => originalGet.call(ctx),
        set: v => {
          originalSet.call(ctx, v);
          const currentVal = originalGet.call(ctx);
          const newVal = this.getCanvasStyle(currentVal);
          if (newVal !== undefined) {
            originalSet.call(ctx, newVal);
          }
        },
        configurable: true,
        enumerable: true,
      });
    }
  }

  /**
   * Restores original fillStyle/strokeStyle on a group context.
   */
  cleanupGroupStyles(ctx) {
    const proto = Object.getPrototypeOf(ctx);
    for (const prop of ["fillStyle", "strokeStyle"]) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, prop);
      Object.defineProperty(ctx, prop, {
        get: descriptor.get ? descriptor.get.bind(ctx) : undefined,
        set: descriptor.set ? descriptor.set.bind(ctx) : undefined,
        configurable: true,
        enumerable: true,
      });
    }
  }

  /**
   * Removes all our property definitions and method wraps on this.ctx.
   */
  unwrap() {
    const proto = Object.getPrototypeOf(this.ctx);
    // Restore fillStyle and strokeStyle
    ["fillStyle", "strokeStyle"].forEach(prop => {
      const descriptor = Object.getOwnPropertyDescriptor(proto, prop);
      Object.defineProperty(this.ctx, prop, {
        get: descriptor.get ? descriptor.get.bind(this.ctx) : undefined,
        set: descriptor.set ? descriptor.set.bind(this.ctx) : undefined,
        configurable: true,
        enumerable: true,
      });
    });
    // Restore original methods
    this.ctx.fill = proto.fill;
    this.ctx.fillRect = proto.fillRect;
    this.ctx.stroke = proto.stroke;
    this.ctx.strokeRect = proto.strokeRect;
    this.ctx.fillText = proto.fillText;
    this.ctx.drawImage = proto.drawImage;
  }

  deleteCachedImage() {
    delete this.cachedImage;
  }

  updateTextStyle(args) {
    const style = this.ctx.fillStyle;
    if (!this.hasBackgrounds) {
      return;
    }
    // text, x, y
    const bg = this.getCanvasColor(args[0], args[1], args[2]);
    const newStyle = this.getCanvasStyle(style, bg);
    if (newStyle !== style) {
      this.origFillStyle(newStyle);
    }
  }

  getCanvasStyle(style, bg) {
    if (typeof style !== "string") {
      return;
    }
    style = new Color(style);
    const key = style.hex + (bg?.hex || "");
    let newStyle = this.styleCache.get(key);
    if (!newStyle) {
      newStyle = bg ? this.getTextStyle(style, bg) : this.calcStyle(style);
      this.styleCache.set(key, newStyle);
    }
    return newStyle.toHex(style.alpha);
  }

  calcStyle(color) {
    if (color.chroma > 10) {
      if (this.dark) {
        const [L, a, b] = color.lab;
        // High-lightness pastel fills (callout boxes, table stripes, diagram tint bands)
        // are background surfaces, not foreground ink: invert into refined dark-tinted surfaces.
        if (L > 78) {
          const bgL = this.background.lightness;
          const targetL = Math.min(26, bgL + 4 + (100 - L) * 0.68);
          const chromaScale = color.chroma > 28 ? 0.48 : 0.62;
          return new Color([targetL, a * chromaScale, b * chromaScale], "lab");
        }
        // Colored ink, headings, links, and chart series: preserve hue and lift into
        // crisp Modus Vivendi luminous range on dark surfaces.
        const maxL = Math.min(82, this.foreground.lightness - 6);
        const minL = Math.min(66, maxL);
        const t = Math.max(0, Math.min(1, (78 - L) / 78));
        const targetL = minL + t * (maxL - minL);
        const scale = color.chroma < 24 ? Math.min(1.25, 22 / color.chroma) : 1.05;
        return new Color([targetL, a * scale, b * scale], "lab");
      }
      return color;
    }
    const whiteL = Color.white.lightness;
    return this.gradient(1 - color.lightness / whiteL);
  }

  getTextStyle(color, textBg, minContrast = this.dark ? 42 : 30) {
    const diffL = clr => Math.abs(clr.lightness - textBg.lightness);

    if (this.background.deltaE(textBg) > 2.3 && diffL(color) < minContrast) {
      return [color, this.background, this.foreground].reduce((best, clr) =>
        diffL(clr) > diffL(best) ? clr : best
      );
    }
    return color;
  }

  distinctColors(imageData, cutoffThreshold) {
    const { data } = imageData;
    const colorSet = new Set();
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const colorKey = (((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | 0xff) >>> 0;
      colorSet.add(colorKey);
      if (cutoffThreshold && colorSet.size >= cutoffThreshold) {
        return colorSet.size;
      }
    }
    return colorSet.size;
  }

  neutralRatio(imageData, deviation = 12, step = 16) {
    const { data } = imageData;
    let neutral = 0;
    let total = 0;

    for (let i = 0; i < data.length; i += 4 * step) {
      const alpha = data[i + 3];
      if (alpha < 32) {
        continue;
      }
      total++;
      if (this.isColorNeutral(data[i], data[i + 1], data[i + 2], deviation)) {
        neutral++;
      }
    }

    return total ? neutral / total : 0;
  }

  averageLightness(imageData) {
    const { data } = imageData;
    let luminanceSum = 0;

    for (let i = 0; i < data.length; i += 4) {
      let r = data[i];
      let g = data[i + 1];
      let b = data[i + 2];
      const a = data[i + 3];

      // We assume that the background under the transparent image is white.
      // But that's not necessarily right
      if (a < 64) {
        r = 255;
        g = 255;
        b = 255;
      }

      // Integer-math version of 0.2126*r + 0.7152*g + 0.0722*b
      // (scaled by 10 000 to keep precision, then shifted back down)
      luminanceSum += (2126 * r + 7152 * g + 722 * b) >>> 0;
    }

    const pixelCount = data.length >> 2;// divide by 4
    const avg = luminanceSum / pixelCount; // still scaled ×10 000
    return Math.round(avg / 10_000); // scale back to 0 … 255
  }

  analyzeImageForDark(imageData) {
    const { data, width, height } = imageData;
    const isLightBgPixel = (r, g, b) =>
      r >= 216 && g >= 216 && b >= 216 && this.isColorNeutral(r, g, b, 24);

    // 1. Sample perimeter pixels to detect white/ivory-canvas diagrams & charts
    let borderOpaque = 0;
    let borderLight = 0;
    const xStep = Math.max(1, Math.floor(width / 64));
    const yStep = Math.max(1, Math.floor(height / 64));
    const samplePixel = (x, y) => {
      const idx = (y * width + x) * 4;
      if (data[idx + 3] < 64) {
        return;
      }
      borderOpaque++;
      if (isLightBgPixel(data[idx], data[idx + 1], data[idx + 2])) {
        borderLight++;
      }
    };
    const insetX = Math.min(2, Math.max(0, width - 1));
    const insetY = Math.min(2, Math.max(0, height - 1));
    for (let x = 0; x < width; x += xStep) {
      samplePixel(x, insetY);
      samplePixel(x, Math.max(0, height - 1 - insetY));
    }
    for (let y = 0; y < height; y += yStep) {
      samplePixel(insetX, y);
      samplePixel(Math.max(0, width - 1 - insetX), y);
    }
    const borderLightRatio = borderOpaque ? borderLight / borderOpaque : 0;

    // 2. Subsample interior for overall luminance and light-neutral canvas ratio
    const totalPixels = width * height;
    const stride = Math.max(1, Math.floor(totalPixels / 2000));
    let opaqueCount = 0;
    let lightNeutralCount = 0;
    let lumSum = 0;
    for (let p = 0; p < totalPixels; p += stride) {
      const i = p * 4;
      const a = data[i + 3];
      if (a < 64) {
        continue;
      }
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      opaqueCount++;
      lumSum += 0.299 * r + 0.587 * g + 0.114 * b;
      if (r >= 210 && g >= 210 && b >= 210 && this.isColorNeutral(r, g, b, 24)) {
        lightNeutralCount++;
      }
    }

    return {
      borderLightRatio,
      interiorLightRatio: opaqueCount ? lightNeutralCount / opaqueCount : 0,
      avgLightness: opaqueCount ? lumSum / opaqueCount : 255,
    };
  }

  customDrawImage(args) {
    this.hasBackgrounds = true;
    delete this.cachedImage;

    const img = args[0];
    if (!img) {
      return this.origDrawImage(...args);
    }

    const [bgR, bgG, bgB] = this.background.rgb.map(e => e * 255);
    const [fgR, fgG, fgB] = this.foreground.rgb.map(e => e * 255);

    let sx, sy, sWidth, sHeight, dx, dy, dWidth, dHeight;
    if (args.length === 3) {
      [dx, dy] = [args[1], args[2]];
      sWidth = img.naturalWidth || img.width;
      sHeight = img.naturalHeight || img.height;
      [sx, sy, dWidth, dHeight] = [0, 0, sWidth, sHeight];
    } else if (args.length === 5) {
      [dx, dy, dWidth, dHeight] = [args[1], args[2], args[3], args[4]];
      sWidth = img.naturalWidth || img.width;
      sHeight = img.naturalHeight || img.height;
      [sx, sy] = [0, 0];
    } else if (args.length === 9) {
      [sx, sy, sWidth, sHeight, dx, dy, dWidth, dHeight] = args.slice(1);
    } else {
      return this.origDrawImage(...args);
    }

    const pageWidth = this.pageWidth || this.ctx.canvas.width;
    const pageHeight = this.pageHeight || this.ctx.canvas.height;

    const { a, b, c, d } = this.ctx.getTransform();
    const imageWidth = Math.abs(a * dWidth) + Math.abs(c * dHeight);
    const imageHeight = Math.abs(b * dWidth) + Math.abs(d * dHeight);
    const pageArea = pageWidth * pageHeight;
    const entirePage =
      Math.abs(pageArea - imageWidth * imageHeight) < pageArea * 0.25;

    const offCanvas = document.createElement("canvas");
    offCanvas.width = sWidth;
    offCanvas.height = sHeight;
    const offCtx = offCanvas.getContext("2d");
    offCtx.drawImage(img, sx, sy, sWidth, sHeight, 0, 0, sWidth, sHeight);
    const imageData = offCtx.getImageData(0, 0, sWidth, sHeight);

    let type = "overlay";
    let photoAvgLightness = 128;

    if (this.forceInversion) {
      type = "invert";
    } else {
      if (entirePage) {
        const lightness = this.averageLightness(imageData);
        if (!this.fullPageImageDetected) {
          this.fullPageImageDetected = true;
          if (this.dark && lightness >= 150) {
            type = "invert";
            this.forceInversion = true;
          }
        }
        if (!this.dark && lightness >= 150 && this.neutralRatio(imageData) >= 0.9) {
          type = "gradient";
        }
      }
      // This is mainly necessary for IEEE TRANSACTIONS papers because they
      // use formulas as images instead of glyphs or vector graphics
      else {
        const distinctColors = this.distinctColors(imageData, 3);
        if (distinctColors <= 2) {
          type = "replace";
        } else if (this.dark && sWidth >= 24 && sHeight >= 24) {
          const stats = this.analyzeImageForDark(imageData);
          photoAvgLightness = stats.avgLightness;
          // White/warm-ivory canvas diagrams, plots, tables, and formulas -> hue-preserving dark invert.
          // Natural photographs and dark screenshots -> preserve authentic colors with gentle night dimming.
          if (stats.borderLightRatio >= 0.65 && stats.interiorLightRatio >= 0.42) {
            type = "invert";
          } else {
            type = "photo";
          }
        }
      }
    }

    const data = imageData.data;

    if (type === "gradient") {
      const colorDeviation = 12;
      const lumaR = 0.299;
      const lumaG = 0.587;
      const lumaB = 0.114;

      for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3];
        if (!alpha) {
          continue;
        }
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (!this.isColorNeutral(r, g, b, colorDeviation)) {
          continue;
        }

        const brightness = (r * lumaR + g * lumaG + b * lumaB) / 255;
        data[i] = Math.round(bgR + (fgR - bgR) * (1 - brightness));
        data[i + 1] = Math.round(bgG + (fgG - bgG) * (1 - brightness));
        data[i + 2] = Math.round(bgB + (fgB - bgB) * (1 - brightness));
      }

      offCtx.putImageData(imageData, 0, 0);
      if (args.length === 3) {
        this.origDrawImage(offCanvas, dx, dy);
      } else if (args.length === 5) {
        this.origDrawImage(offCanvas, dx, dy, dWidth, dHeight);
      } else {
        this.origDrawImage(offCanvas, 0, 0, sWidth, sHeight, dx, dy, dWidth, dHeight);
      }
    } else if (type === "replace") {
      const whiteThreshold = 200;
      const blackThreshold = 50;
      const colorDeviation = 1;

      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const avg = (r + g + b) / 3;
        const isNeutral = this.isColorNeutral(r, g, b, colorDeviation);
        if (isNeutral && avg > whiteThreshold) {
          data[i] = bgR;
          data[i + 1] = bgG;
          data[i + 2] = bgB;
        } else if (isNeutral && avg < blackThreshold) {
          data[i] = fgR;
          data[i + 1] = fgG;
          data[i + 2] = fgB;
        }
      }
      offCtx.putImageData(imageData, 0, 0);
      // draw the processed offCanvas
      if (args.length === 3) {
        this.origDrawImage(offCanvas, dx, dy);
      } else if (args.length === 5) {
        this.origDrawImage(offCanvas, dx, dy, dWidth, dHeight);
      } else {
        this.origDrawImage(offCanvas, 0, 0, sWidth, sHeight, dx, dy, dWidth, dHeight);
      }
    } else if (type === "invert") {
      // Hue-preserving luminance inversion mapped smoothly onto [bg, fg]:
      // white/ivory canvas -> seamless theme bg, black lines/text -> crisp theme fg,
      // colored curves/bars keep their authentic hue instead of inverting red<->cyan.
      const LUMA_R = 0.299;
      const LUMA_G = 0.587;
      const LUMA_B = 0.114;

      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) {
          continue;
        }
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const y = r * LUMA_R + g * LUMA_G + b * LUMA_B;
        const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const spread = maxC - minC;

        let outR, outG, outB;
        if (spread <= 24) {
          // Neutral & warm-ivory tones: snap near-white canvas cleanly to theme bg
          // and map ink smoothly along the [bg, fg] ramp.
          let t = (255 - y) / 255;
          if (t < 0.045) {
            t = 0;
          } else {
            t = (t - 0.045) / 0.955;
          }
          outR = bgR + t * (fgR - bgR);
          outG = bgG + t * (fgG - bgG);
          outB = bgB + t * (fgB - bgB);
        } else {
          // Chromatic pixels: preserve exact hue while adapting luminance for dark bg.
          // Pale tinted fills invert to dark tints; saturated strokes stay luminous.
          const yInv = y > 210
            ? (255 - y) * 0.9
            : Math.max(136, 255 - y * 0.68);
          const dr = r - y;
          const dg = g - y;
          const db = b - y;
          let s = 1;
          if (yInv + dr > 255) s = Math.min(s, (255 - yInv) / dr);
          else if (yInv + dr < 0) s = Math.min(s, -yInv / dr);
          if (yInv + dg > 255) s = Math.min(s, (255 - yInv) / dg);
          else if (yInv + dg < 0) s = Math.min(s, -yInv / dg);
          if (yInv + db > 255) s = Math.min(s, (255 - yInv) / db);
          else if (yInv + db < 0) s = Math.min(s, -yInv / db);
          const hr = yInv + dr * s;
          const hg = yInv + dg * s;
          const hb = yInv + db * s;
          // Blend gently into theme dynamic range
          outR = bgR + (hr / 255) * (fgR - bgR);
          outG = bgG + (hg / 255) * (fgG - bgG);
          outB = bgB + (hb / 255) * (fgB - bgB);
        }

        data[i] = Math.min(255, Math.max(0, Math.round(outR)));
        data[i + 1] = Math.min(255, Math.max(0, Math.round(outG)));
        data[i + 2] = Math.min(255, Math.max(0, Math.round(outB)));
      }

      // push the processed pixels to the off-screen canvas …
      offCtx.putImageData(imageData, 0, 0);

      // … and draw it back using the same geometry logic as before
      if (args.length === 3) {
        this.origDrawImage(offCanvas, dx, dy);
      } else if (args.length === 5) {
        this.origDrawImage(offCanvas, dx, dy, dWidth, dHeight);
      } else {
        this.origDrawImage(offCanvas, 0, 0, sWidth, sHeight, dx, dy, dWidth, dHeight);
      }
    } else if (type === "photo") {
      // Preserve authentic colors for natural photos & dark screenshots;
      // apply subtle night-time glare attenuation only to bright daylight photos.
      this.ctx.save();
      this.ctx.globalCompositeOperation = "source-over";
      this.ctx.globalAlpha = 1;
      if (photoAvgLightness > 105) {
        this.ctx.filter = "brightness(0.90) contrast(1.02)";
      }
      this.origDrawImage(...args);
      this.ctx.restore();
    } else if (type === "overlay") {
      // Full-page scans must remain opaque, otherwise OCR/underlying content
      // can bleed through in themed modes. Keep partial opacity only for
      // smaller overlays where the theme should still influence the page.
      this.ctx.globalCompositeOperation = "source-over";
      this.ctx.globalAlpha = entirePage ? 1 : 0.8;
      this.origDrawImage(...args);
    }
  }

  isColorNeutral(r, g, b, dev) {
    const r_g = Math.abs(r - g);
    const r_b = Math.abs(r - b);
    const g_b = Math.abs(g - b);
    return r_g < dev && r_b < dev && g_b < dev;
  }

  getCanvasColor(text, tx, ty) {
    if (!this.cachedImage) {
      const canvasWidth = this.ctx.canvas.width;
      const canvasHeight = this.ctx.canvas.height;
      this.cachedImage = this.ctx.getImageData(0, 0, canvasWidth, canvasHeight);
    }

    const mtr = this.ctx.measureText(text);
    const dx = mtr.width / 2;
    const dy = (mtr.actualBoundingBoxAscent - mtr.actualBoundingBoxDescent) / 2;

    const tfm = this.ctx.getTransform();
    let { x, y } = tfm.transformPoint({ x: tx + dx, y: ty - dy });
    x = Math.round(x);
    y = Math.round(y);

    const canvasWidth = this.ctx.canvas.width;
    const canvasHeight = this.ctx.canvas.height;
    if (x < 0 || y < 0 || x >= canvasWidth || y >= canvasHeight) {
      console.warn("Coordinates out of bounds for canvas size.");
      return new Color([0, 0, 0]);
    }

    const index = (y * canvasWidth + x) * 4;
    const data = this.cachedImage.data;
    const rgb = [
      data[index] / 255,
      data[index + 1] / 255,
      data[index + 2] / 255,
    ];
    return new Color(rgb);
  }
}

export { Blender };
