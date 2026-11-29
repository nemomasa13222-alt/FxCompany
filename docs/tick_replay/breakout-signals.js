window.TickReplaySignals = (() => {
  const minuteMs = 60000;
  const jst = 9 * 60 * minuteMs;
  const pip = .01;
  const eps = 1e-9;

  function prepare(warmup, ticks) {
    const signals = { reversal: [], levels: [], extensions: [] };
    if (!ticks.length) return signals;
    const warmupStart = Math.floor(ticks[0].t / minuteMs) * minuteMs - 120 * minuteMs;
    let completed = [], bar = null, day = null, previousMid = null;
    let pivots = [], waiting = [], recentBreakouts = [], watching = [];

    function confirmPivots(epoch, index) {
      if (completed.length !== 3) return;
      const [before, pivot, after] = completed;
      if (after.minute - before.minute !== 2) return;
      const confirmed = (after.minute + 1) * minuteMs - jst;
      pivots = pivots.filter(other => pivot.minute - other.minute <= 30);
      for (const side of [-1, 1]) {
        const edge = side === 1 ? pivot.high : pivot.low;
        const edgeBefore = side === 1 ? before.high : before.low;
        const edgeAfter = side === 1 ? after.high : after.low;
        const reaction = side === 1 ? after.low : after.high;
        if ((edge - edgeBefore) * side <= eps ||
            (edge - edgeAfter) * side < -eps ||
            (edge - reaction) * side < 2 * pip - eps) continue;

        let level = null, reference = null;
        for (const other of pivots) {
          if (other.side !== side || pivot.minute - other.minute < 3 || Math.abs(other.edge - edge) > pip + eps) continue;
          const farther = side === 1 ? Math.max(edge, other.edge) : Math.min(edge, other.edge);
          if (level === null || (farther - level) * side >= 0) {
            level = farther;
            reference = other;
          }
        }
        pivots.push({ side, edge, minute: pivot.minute });
        if (level !== null && epoch <= confirmed + 20 * minuteMs && (previousMid - level) * side <= eps) {
          waiting.push({ side, level, confirmed, expires: confirmed + 20 * minuteMs });
          if (index >= 0) {
            signals.levels.push({ index, time: Math.floor((epoch + jst) / minuteMs) * 60, day, side, level,
              first: { time: reference.minute * 60, price: reference.edge },
              second: { time: pivot.minute * 60, price: edge } });
          }
        }
      }
    }

    function record(kind, index, tick, side, mid, level, origin) {
      if (index < 0) return;
      signals[kind].push({ index, epoch: tick.t, time: Math.floor((tick.t + jst) / minuteMs) * 60,
        day, side, price: mid, level, origin });
    }

    function read(tick, index) {
      const mid = (tick.b + tick.a) / 2;
      const minute = Math.floor((tick.t + jst) / minuteMs);
      const tradeDay = Math.floor((minute - 360) / 1440);
      if (bar?.minute !== minute) {
        if (tradeDay !== day) {
          completed = [];
          pivots = [];
          waiting = [];
          recentBreakouts = [];
          watching = [];
        } else {
          completed.push(bar);
          if (completed.length > 3) completed.shift();
          confirmPivots(tick.t, index);
        }
        day = tradeDay;
        bar = { minute, high: mid, low: mid };
      } else {
        bar.high = Math.max(bar.high, mid);
        bar.low = Math.min(bar.low, mid);
      }

      const crossed = [];
      waiting = waiting.filter(candidate => {
        if (tick.t > candidate.expires) return false;
        if ((mid - candidate.level) * candidate.side <= eps) return true;
        crossed.push(candidate);
        return false;
      });
      if (crossed.length) {
        crossed.sort((a, b) => b.confirmed - a.confirmed || a.side - b.side || a.level - b.level);
        recentBreakouts = recentBreakouts.filter(item => tick.t - item.origin <= 20 * minuteMs);
        for (const candidate of crossed) {
          const { side, level } = candidate;
          if (recentBreakouts.some(item => item.side === side && Math.abs(level - item.level) <= pip + eps)) continue;
          const setup = { side, level, origin: tick.t, startTime: minute * 60, startPrice: mid, pushed: null };
          recentBreakouts.push(setup);
          watching.push(setup);
        }
      }
      watching = watching.filter(setup => {
        const { side, level, origin } = setup;
        const moved = (mid - level) * side;
        if (setup.pushed === null) {
          if (tick.t - origin > 10 * minuteMs) return false;
          if (moved >= 5 * pip - eps) {
            setup.pushed = tick.t;
            if (index >= 0) signals.extensions.push({ index, time: minute * 60, epoch: tick.t,
              startTime: setup.startTime, startPrice: setup.startPrice, price: mid, side, day, origin, level });
          }
          return true;
        }
        if (tick.t - setup.pushed > 20 * minuteMs) return false;
        if (tick.t > setup.pushed && moved <= -pip + eps) {
          record('reversal', index, tick, -side, mid, level, origin);
          return false;
        }
        return true;
      });
      previousMid = mid;
    }

    for (const tick of warmup) if (tick.t >= warmupStart) read(tick, -1);
    ticks.forEach(read);
    return signals;
  }

  function firstAfter(items, key, value) {
    let lo = 0, hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (items[mid][key] <= value) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  function attach(chart, series, displayPrice) {
    const scale = chart.timeScale();
    let active = { levels: [], extensions: [], reversal: [] };
    let until = { levels: 0, extensions: 0, reversal: 0 };
    let requestUpdate = () => {};
    const paint = {
      draw(target) {
        if (!until.levels && !until.extensions) return;
        const visible = scale.getVisibleRange();
        if (!visible) return;
        target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
          const logical = scale.getVisibleLogicalRange();
          const spacing = logical ? width / Math.max(1, logical.to - logical.from + 1) : scale.options().barSpacing;
          const compact = spacing < 6;
          const xAt = time => scale.timeToCoordinate(time);
          const yAt = price => series.priceToCoordinate(displayPrice(price));
          function dot(x, y, color) {
            if (x === null || y === null || x < 0 || x > width || y < 0 || y > height) return;
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.arc(x, y, 2.7, 0, 2 * Math.PI);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.strokeStyle = color;
            ctx.stroke();
          }

          function compactLevels() {
            const shown = new Set();
            ctx.lineWidth = 1.8;
            ctx.setLineDash([5, 3]);
            const first = firstAfter(active.levels, 'time', visible.from - 60);
            const end = Math.min(until.levels, firstAfter(active.levels, 'time', visible.to));
            for (let i = end - 1; i >= first && shown.size < 2; i--) {
              const item = active.levels[i];
              if (shown.has(item.side)) continue;
              const x = xAt(item.time), y = yAt(item.level);
              if (x === null || y === null || x < 0 || x > width || y < 0 || y > height) continue;
              const left = Math.max(2, x - 48);
              const right = Math.min(width - 2, Math.max(x + 2, left + 30));
              if (right <= left) continue;
              ctx.strokeStyle = item.side === 1 ? '#b76a1f' : '#0f766e';
              ctx.beginPath();
              ctx.moveTo(left, y);
              ctx.lineTo(right, y);
              ctx.stroke();
              shown.add(item.side);
            }
          }

          function compactStretch() {
            const first = firstAfter(active.extensions, 'time', visible.from - 60);
            const end = Math.min(until.extensions, firstAfter(active.extensions, 'time', visible.to));
            for (let i = end - 1; i >= first; i--) {
              const item = active.extensions[i];
              const x = xAt(item.time), y0 = yAt(item.startPrice), y1 = yAt(item.price);
              if (x === null || y0 === null || y1 === null || x < 0 || x > width ||
                  Math.max(y0, y1) < 0 || Math.min(y0, y1) > height) continue;
              const at = Math.max(8, Math.min(width - 7, x - 9));
              ctx.strokeStyle = '#2563eb';
              ctx.lineWidth = 2;
              ctx.setLineDash([]);
              ctx.beginPath();
              ctx.moveTo(at - 3, y0);
              ctx.lineTo(at + 3, y0);
              ctx.moveTo(at, y0);
              ctx.lineTo(at, y1);
              ctx.moveTo(at - 3, y1);
              ctx.lineTo(at + 3, y1);
              ctx.stroke();
              return;
            }
          }

          ctx.save();
          if (compact) {
            compactLevels();
            compactStretch();
            ctx.restore();
            return;
          }
          ctx.lineWidth = 1.25;
          const stretchStart = firstAfter(active.extensions, 'time', visible.from - 60);
          const stretchEnd = Math.min(until.extensions, firstAfter(active.extensions, 'time', visible.to + 10 * 60));
          for (let i = stretchStart; i < stretchEnd; i++) {
            const item = active.extensions[i];
            const finish = xAt(item.time);
            const start = xAt(item.startTime);
            const y0 = yAt(item.startPrice);
            const y1 = yAt(item.price);
            if (finish === null || y0 === null || y1 === null) continue;
            const left = Math.max(0, (start ?? finish) - spacing / 2);
            const right = Math.min(width, finish + spacing / 2);
            if (right <= left || Math.max(y0, y1) < 0 || Math.min(y0, y1) > height) continue;
            ctx.fillStyle = '#2563eb1a';
            ctx.fillRect(left, Math.min(y0, y1), right - left, Math.abs(y0 - y1));
            ctx.strokeStyle = '#2563eb';
            ctx.setLineDash([3, 3]);
            ctx.strokeRect(left, Math.min(y0, y1), right - left, Math.abs(y0 - y1));
            dot(start, y0, '#2563eb');
            dot(finish, y1, '#2563eb');
          }
          const levelStart = firstAfter(active.levels, 'time', visible.from - 60);
          const levelEnd = Math.min(until.levels, firstAfter(active.levels, 'time', visible.to + 33 * 60));
          for (let i = levelStart; i < levelEnd; i++) {
            const item = active.levels[i];
            const finish = xAt(item.time);
            const y = yAt(item.level);
            if (finish === null || y === null || y < 0 || y > height) continue;
            const x0 = xAt(item.first.time);
            const x1 = xAt(item.second.time);
            const left = Math.max(0, (x0 ?? finish - 30) - spacing / 2);
            const right = Math.min(width, finish + spacing / 2);
            if (right <= left) continue;
            const color = item.side === 1 ? '#b76a1f' : '#0f766e';
            ctx.strokeStyle = color;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(left, y);
            ctx.lineTo(right, y);
            ctx.stroke();
            dot(x0, yAt(item.first.price), color);
            dot(x1, yAt(item.second.price), color);
          }
          ctx.restore();
        });
      },
    };
    const view = { renderer: () => paint, zOrder: () => 'top' };
    series.attachPrimitive({
      attached: options => { requestUpdate = options.requestUpdate; },
      paneViews: () => [view],
    });
    return {
      show(next, index, epoch, enabled) {
        const ends = {
          levels: enabled.reversal ? firstAfter(next.levels, 'index', index) : 0,
          extensions: enabled.breakout ? firstAfter(next.extensions, 'index', index) : 0,
          reversal: enabled.reversal ? firstAfter(next.reversal, 'index', index) : 0,
        };
        if (active !== next || until.levels !== ends.levels || until.extensions !== ends.extensions || until.reversal !== ends.reversal) {
          active = next;
          until = ends;
          requestUpdate();
        }
        const day = Math.floor(((epoch + jst) / minuteMs - 360) / 1440);
        let high, low;
        for (let i = until.levels - 1; i >= 0 && (!high || !low); i--) {
          const level = active.levels[i];
          if (level.day !== day) break;
          if (level.side === 1) high ??= level;
          else low ??= level;
        }
        const extension = active.extensions[until.extensions - 1];
        const reversal = active.reversal[until.reversal - 1];
        return { high, low, extension: extension?.day === day ? extension : null,
          reversal: reversal?.day === day ? reversal : null };
      },
    };
  }

  return { prepare, attach };
})();
