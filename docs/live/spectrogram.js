const rows = 360;
export const updatesPerSecond = 12;
const minimum = -110;
const maximum = -25;
const empty = -160;
const stops = [[16, 18, 30], [71, 51, 135], [190, 78, 162], [255, 215, 159]];
const colours = Array.from({ length: 256 }, (_, value) => {
  const position = value / 255 * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.floor(position));
  return stops[index].map((component, channel) =>
    Math.round(component + (stops[index + 1][channel] - component) * (position - index)));
});
const clamp = (value) => Math.min(1, Math.max(0, value));
const level = (db) => clamp((db - minimum) / (maximum - minimum));
const formatHz = (hz) => Math.round(hz).toLocaleString('sv-SE') + ' Hz';

export class LiveSpectrogram {
  constructor(canvas, settings) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
    this.strip = document.createElement('canvas');
    this.stripContext = this.strip.getContext('2d');
    this.latest = new Float32Array(rows).fill(empty);
    this.column = this.stripContext.createImageData(1, rows);
    this.configure(settings);
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  configure({ seconds, maxHz, scale }) {
    this.seconds = seconds;
    this.maxHz = maxHz;
    this.scale = scale;
    this.capacity = seconds * updatesPerSecond;
    this.strip.width = this.capacity;
    this.strip.height = rows;
    this.history = new Int16Array(rows * this.capacity).fill(empty * 10);
    this.next = 0;
    this.count = 0;
    this.cursor = undefined;
    this.latest.fill(empty);
    this.draw();
  }

  add(fft, hzPerBin, blanks = 0) {
    if (blanks >= this.capacity) {
      this.stripContext.clearRect(0, 0, this.capacity, rows);
      this.history.fill(empty * 10);
      this.count = this.capacity;
      this.next = 0;
    } else {
      for (let index = 0; index < blanks; index++) {
        this.stripContext.clearRect(this.next, 0, 1, rows);
        this.history.fill(empty * 10, this.next * rows, (this.next + 1) * rows);
        this.advance();
      }
    }

    const step = this.maxHz / rows / hzPerBin;
    for (let row = 0; row < rows; row++) {
      const lower = Math.round((rows - row - 1) * step);
      const upper = Math.max(lower + 1, Math.round((rows - row) * step));
      let db = empty;
      for (let bin = lower; bin < Math.min(upper, fft.length); bin++) db = Math.max(db, fft[bin]);
      this.latest[row] = db;
      this.history[this.next * rows + row] = Math.round(db * 10);
    }
    const neighbour = Math.max(1, Math.round(18 / this.maxHz * rows));
    for (let row = 0; row < rows; row++) {
      const db = this.latest[row];
      let intensity = level(db);
      if (this.scale === 'contrast') {
        const above = this.latest[Math.max(0, row - neighbour)];
        const below = this.latest[Math.min(rows - 1, row + neighbour)];
        intensity = db > minimum ? clamp((db - (above + below) / 2) / 28) : 0;
      }
      const offset = row * 4;
      this.column.data.set(colours[Math.round(intensity * 255)], offset);
      this.column.data[offset + 3] = 255;
    }
    this.stripContext.putImageData(this.column, this.next, 0);
    this.advance();
    this.draw();
  }

  advance() {
    this.next = (this.next + 1) % this.capacity;
    this.count = Math.min(this.capacity, this.count + 1);
  }

  layout() {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const left = 9;
    const divider = Math.round(width * .32);
    const historyLeft = divider + 3;
    const historyWidth = Math.max(1, width - historyLeft - 7);
    const top = 10;
    return { width, height, left, divider, historyLeft, historyWidth, top, plotHeight: Math.max(1, height - 33) };
  }

  draw() {
    const g = this.layout();
    if (!g.width || !g.height) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const canvasWidth = Math.round(g.width * ratio);
    const canvasHeight = Math.round(g.height * ratio);
    if (this.canvas.width !== canvasWidth || this.canvas.height !== canvasHeight) {
      this.canvas.width = canvasWidth;
      this.canvas.height = canvasHeight;
    }
    const ctx = this.context;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.fillStyle = '#10121e';
    ctx.fillRect(0, 0, g.width, g.height);
    ctx.fillStyle = '#151826';
    ctx.fillRect(g.left, g.top, g.divider - g.left, g.plotHeight);
    this.drawHistory(ctx, g);
    this.drawMeter(ctx, g);
    this.drawAxes(ctx, g);
  }

  drawHistory(ctx, g) {
    ctx.imageSmoothingEnabled = false;
    const scale = g.historyWidth / this.capacity;
    const first = (this.next + this.capacity - this.count) % this.capacity;
    const firstWidth = Math.min(this.capacity - first, this.count);
    const otherWidth = this.count - firstWidth;
    const x = g.historyLeft + (this.capacity - this.count) * scale;
    if (firstWidth) ctx.drawImage(this.strip, first, 0, firstWidth, rows, x, g.top, firstWidth * scale, g.plotHeight);
    if (otherWidth) ctx.drawImage(this.strip, 0, 0, otherWidth, rows,
      x + firstWidth * scale, g.top, otherWidth * scale, g.plotHeight);
  }

  drawMeter(ctx, g) {
    const width = Math.max(1, g.divider - g.left - 10);
    const gradient = ctx.createLinearGradient(g.left, 0, g.left + width, 0);
    gradient.addColorStop(0, '#6354a5');
    gradient.addColorStop(.63, '#bda2f6');
    gradient.addColorStop(1, '#ffd79f');
    ctx.fillStyle = gradient;
    const stride = Math.max(1, Math.ceil(rows / g.plotHeight));
    for (let row = 0; row < rows; row += stride) {
      const y = g.top + row / rows * g.plotHeight;
      const magnitude = level(this.latest[row]);
      if (magnitude > 0) ctx.fillRect(g.left, y, width * magnitude, Math.max(.8, g.plotHeight / rows * stride));
    }
  }

  drawAxes(ctx, g) {
    ctx.font = '10px ui-monospace, monospace';
    ctx.textBaseline = 'alphabetic';
    ctx.strokeStyle = '#b7b9d92a';
    for (let tick = 0; tick <= 4; tick++) {
      const y = g.top + tick / 4 * g.plotHeight;
      ctx.beginPath();
      ctx.moveTo(g.left, y);
      ctx.lineTo(g.historyLeft + g.historyWidth, y);
      ctx.stroke();
      const label = formatHz((1 - tick / 4) * this.maxHz);
      const x = g.divider - ctx.measureText(label).width - 5;
      ctx.fillStyle = '#10121edb';
      ctx.fillRect(x - 2, y - 6, ctx.measureText(label).width + 4, 12);
      ctx.fillStyle = '#e0dae9';
      ctx.textAlign = 'left';
      ctx.fillText(label, x, y + 3);
    }
    const steps = g.historyWidth < 220 ? 2 : 4;
    for (let tick = 0; tick <= steps; tick++) {
      const x = g.historyLeft + tick / steps * g.historyWidth;
      const text = tick === steps ? 'Nu' : '−' + (this.seconds * (1 - tick / steps)).toLocaleString('sv-SE') + ' s';
      ctx.textAlign = tick === 0 ? 'left' : tick === steps ? 'right' : 'center';
      ctx.fillText(text, x, g.height - 6);
    }
    if (this.cursor) {
      const [x, y] = this.cursor;
      ctx.strokeStyle = '#f9f1ff';
      ctx.beginPath();
      ctx.moveTo(x, g.top);
      ctx.lineTo(x, g.top + g.plotHeight);
      ctx.moveTo(g.historyLeft, y);
      ctx.lineTo(g.historyLeft + g.historyWidth, y);
      ctx.stroke();
    }
  }

  inspect(event, pin) {
    const g = this.layout();
    const bounds = this.canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const fraction = (x - g.historyLeft) / g.historyWidth;
    const rowFraction = (y - g.top) / g.plotHeight;
    if (fraction < 0 || fraction >= 1 || rowFraction < 0 || rowFraction >= 1) return '';
    const row = Math.floor(rowFraction * rows);
    const stepsBack = this.capacity - 1 - Math.floor(fraction * this.capacity);
    if (stepsBack >= this.count) return '';
    const column = (this.next - 1 - stepsBack + this.capacity) % this.capacity;
    const db = this.history[column * rows + row] / 10;
    if (db <= empty) return '';
    if (pin) {
      this.cursor = [x, y];
      this.draw();
    }
    const seconds = '−' + (stepsBack / updatesPerSecond).toLocaleString('sv-SE', { maximumFractionDigits: 1 }) + ' s';
    return seconds + ' · ' + formatHz((1 - rowFraction) * this.maxHz) + ' · ' + db.toFixed(1) + ' dBFS';
  }
}
