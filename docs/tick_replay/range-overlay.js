window.TickReplayRanges = (() => {
  const MINUTE = 60000;
  const JST = 9 * 60 * MINUTE;
  const EPS = 1e-9;

  function closedRange(bars, minute) {
    if (bars.length < 15 || bars[0].minute !== minute - 15) return null;
    const high = Math.max(...bars.map(bar => bar.high));
    const low = Math.min(...bars.map(bar => bar.low));
    if (high - low < .02 - EPS || high - low > .10 + EPS) return null;
    const topTouches = bars.filter(bar => high - bar.high <= .01 + EPS);
    const bottomTouches = bars.filter(bar => bar.low - low <= .01 + EPS);
    if (topTouches.at(-1).minute - topTouches[0].minute < 3 ||
        bottomTouches.at(-1).minute - bottomTouches[0].minute < 3) return null;
    return { from: bars[0].minute * 60, to: (minute - 1) * 60, high, low };
  }

  function prepare(warmup, ticks) {
    const frames = [];
    let bars = [], bar, day, candidate = null, pair = null, previousClose = null;
    let records = [], pending = [], sawBreak = new Set(), matched = new Set();
    let changed = true;
    const warmupStart = Math.floor(ticks[0].t / MINUTE) * MINUTE - 135 * MINUTE;

    function read(tick, index) {
      const minute = Math.floor((tick.t + JST) / MINUTE);
      const tradeDay = Math.floor((minute - 360) / 1440);
      const mid = (tick.b + tick.a) / 2;
      if (bar?.minute !== minute) {
        if (day !== tradeDay) {
          bars = [];
          records = [];
          pending = [];
          pair = null;
          previousClose = null;
        } else {
          bars.push(bar);
          if (bars.length > 15) bars.shift();
          previousClose = bar.close;
          records = records.filter(record => tick.t - record.entered <= 120 * MINUTE);
          if (pair && tick.t - pair.epoch > 120 * MINUTE) pair = null;
        }
        day = tradeDay;
        candidate = closedRange(bars, minute);
        bar = { minute, high: mid, low: mid, close: mid };
        sawBreak = new Set();
        matched = new Set();
        changed = true;
      } else {
        bar.high = Math.max(bar.high, mid);
        bar.low = Math.min(bar.low, mid);
        bar.close = mid;
      }

      for (let k = pending.length - 1; k >= 0; k--) {
        const record = pending[k];
        const distance = (mid - record.entryPrice) * record.side;
        if (tick.t - record.entered > 10 * MINUTE || distance <= -.03 + EPS) {
          pending.splice(k, 1);
        } else if (distance >= .05 - EPS) {
          record.confirmed = tick.t;
          pending.splice(k, 1);
        }
      }
      if (candidate) {
        for (const side of [1, -1]) {
          const edge = side === 1 ? candidate.high : candidate.low;
          if ((mid - edge) * side <= EPS) continue;
          const begins = candidate.from * 1000 - JST;
          if (!matched.has(side)) {
            let old = null;
            for (let k = records.length - 1; k >= 0; k--) {
              const record = records[k];
              if (record.side === side && !record.used && record.confirmed !== null &&
                  record.confirmed < begins && tick.t - record.entered <= 120 * MINUTE &&
                  Math.abs(record.edge - edge) <= .01 + EPS &&
                  (previousClose - record.edge) * side <= EPS &&
                  (mid - record.edge) * side > EPS) {
                old = record;
                break;
              }
            }
            if (old) {
              const level = side === 1 ? Math.max(edge, old.edge) : Math.min(edge, old.edge);
              pair = { first: old.range, second: candidate, from: old.minute * 60,
                to: minute * 60, level, epoch: tick.t };
              matched.add(side);
              for (const record of records) {
                if (record.side === side && record.confirmed !== null && record.confirmed < begins &&
                    Math.abs(record.edge - old.edge) <= .01 + EPS) record.used = true;
              }
              changed = true;
            }
          }
          if (!sawBreak.has(side)) {
            const record = { side, edge, range: candidate, minute, entered: tick.t,
              entryPrice: mid, confirmed: null, used: false };
            records.push(record);
            pending.push(record);
            sawBreak.add(side);
          }
        }
      }
      if (index >= 0 && (changed || index === 0)) {
        frames.push({ index, candidate, pair });
        changed = false;
      }
    }
    for (const tick of warmup) if (tick.t >= warmupStart) read(tick, -1);
    ticks.forEach(read);
    return frames;
  }

  function at(frames, index) {
    let lo = 0, hi = frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].index <= index) lo = mid + 1; else hi = mid;
    }
    return frames[lo - 1] ?? null;
  }

  function attach(chart, series, displayPrice) {
    const scale = chart.timeScale();
    let frame = null, firstTime = null, requestUpdate = () => {};
    const paint = {
      draw(target) {
        if (!frame) return;
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
          const spacing = scale.options().barSpacing;
          function drawRange(range, title, stroke, fill, dashed = false) {
            if (!range || range.to < firstTime) return;
            const start = scale.timeToCoordinate(Math.max(firstTime, range.from));
            const end = scale.timeToCoordinate(range.to);
            const top = series.priceToCoordinate(displayPrice(range.high));
            const bottom = series.priceToCoordinate(displayPrice(range.low));
            if ([start, end, top, bottom].some(value => value === null)) return;
            const x = start - spacing / 2, w = end - start + spacing;
            const y = Math.min(top, bottom), h = Math.abs(top - bottom);
            if (x + w < 0 || x > width || y + h < 0 || y > height) return;
            ctx.fillStyle = fill;
            ctx.fillRect(x, y, w, h);
            ctx.strokeStyle = stroke;
            ctx.setLineDash(dashed ? [4, 3] : []);
            ctx.strokeRect(x, y, w, h);
            ctx.setLineDash([]);
            const labelX = Math.max(2, x + 4);
            const labelY = Math.max(2, y + 4);
            ctx.font = '600 11px sans-serif';
            ctx.textBaseline = 'top';
            const labelWidth = ctx.measureText(title).width + 8;
            if (labelX + labelWidth < Math.min(width, x + w) && labelY + 17 < height) {
              ctx.fillStyle = '#ffffffed';
              ctx.fillRect(labelX, labelY, labelWidth, 17);
              ctx.fillStyle = stroke;
              ctx.fillText(title, labelX + 4, labelY + 3);
            }
          }
          ctx.save();
          ctx.lineWidth = 1;
          if (frame.candidate !== frame.pair?.second) {
            drawRange(frame.candidate, 'レンジ候補', '#0f766e', '#0f766e0d', true);
          }
          if (frame.pair) {
            const { first, second, from, to, level } = frame.pair;
            drawRange(first, 'レンジ①', '#2563eb', '#2563eb15');
            drawRange(second, 'レンジ②', '#7c3aed', '#7c3aed1a');
            if (to >= firstTime) {
              const left = scale.timeToCoordinate(Math.max(firstTime, from));
              const right = scale.timeToCoordinate(to);
              const y = series.priceToCoordinate(displayPrice(level));
              if ([left, right, y].every(value => value !== null)) {
                ctx.strokeStyle = '#7c3aed';
                ctx.setLineDash([5, 4]);
                ctx.beginPath();
                ctx.moveTo(left, y);
                ctx.lineTo(right, y);
                ctx.stroke();
              }
            }
          }
          ctx.restore();
        });
      },
    };
    const view = { renderer: () => paint, zOrder: () => 'bottom' };
    series.attachPrimitive({
      attached: options => { requestUpdate = options.requestUpdate; },
      paneViews: () => [view],
    });
    return {
      show(next, start, force = false) {
        if (!force && frame === next && firstTime === start) return;
        frame = next;
        firstTime = start;
        requestUpdate();
      },
    };
  }
  return { prepare, at, attach };
})();
