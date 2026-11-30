window.TickReplayPriceLines = (() => {
  const holdMs = 450;
  const hitRadius = 13;
  const tapSlop = 8;
  const dragSlop = 6;
  const lineColor = '#7c3aed';

  function attach(chart, series, { storageKey, convertPrice, formatPrice }) {
    const pane = document.getElementById('chart');
    const wrapper = pane.parentElement;
    const add = wrapper.querySelector('.manualLineBtn');
    const hint = document.getElementById('manualLineHint');
    const menu = document.createElement('div');
    menu.className = 'manualLineMenu';
    menu.hidden = true;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '削除';
    remove.setAttribute('aria-label', 'この横ラインを削除');
    menu.append(remove);
    wrapper.append(menu);

    let levels = readLevels();
    const priceLines = new Map();
    let placing = false;
    let placementPointer = null;
    let drag = null;
    let menuPrice = null;

    function readLevels() {
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey));
        return new Set(Array.isArray(saved) ? saved.filter(price => Number.isFinite(price) && price > 0) : []);
      } catch {
        return new Set();
      }
    }

    function saveLevels() {
      try { localStorage.setItem(storageKey, JSON.stringify([...levels])); } catch {}
      render();
    }

    function render() {
      for (const line of priceLines.values()) series.removePriceLine(line);
      priceLines.clear();
      for (const price of levels) {
        priceLines.set(price, series.createPriceLine({
          price: convertPrice(price), color: lineColor,
          lineStyle: LightweightCharts.LineStyle.Dashed, lineWidth: 1,
          axisLabelVisible: true, title: '',
        }));
      }
    }

    function setPlacement(active) {
      placing = active;
      placementPointer = null;
      add.setAttribute('aria-pressed', String(active));
      hint.hidden = !active;
      pane.classList.toggle('placingManualLine', active);
    }

    function priceAt(y) {
      const price = series.coordinateToPrice(y);
      if (!Number.isFinite(price) || price <= 0) return null;
      const rounded = Number(formatPrice(price));
      // The inverse quote uses the same conversion in both directions.
      return rounded ? convertPrice(rounded) : null;
    }

    function hasLevel(price, except = null) {
      const label = formatPrice(convertPrice(price));
      return [...levels].some(level => level !== except && formatPrice(convertPrice(level)) === label);
    }

    function paneHeight(bounds) {
      return bounds.height - chart.timeScale().height();
    }

    function paneY(event) {
      const bounds = pane.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      return x >= 0 && x < bounds.width - chart.priceScale('right').width() &&
        y >= 0 && y < paneHeight(bounds) ? y : null;
    }

    function closeMenu() {
      menu.hidden = true;
      menuPrice = null;
    }

    function openMenu(held) {
      const bounds = wrapper.getBoundingClientRect();
      const x = held.x - bounds.left;
      const y = held.y - bounds.top;
      menuPrice = held.price;
      menu.hidden = false;
      const margin = 8;
      const left = Math.max(margin, Math.min(bounds.width - menu.offsetWidth - margin, x - menu.offsetWidth / 2));
      let top = y - menu.offsetHeight - margin;
      if (top < Math.max(margin, margin - bounds.top)) top = y + margin;
      menu.style.left = left + 'px';
      menu.style.top = Math.max(margin, Math.min(bounds.height - menu.offsetHeight - margin, top)) + 'px';
    }

    function finishDrag(commit = false) {
      const held = drag;
      if (!held) return;
      clearTimeout(held.timer);
      drag = null;
      if (!held.active) return;
      pane.classList.remove('draggingManualLine');
      if (pane.hasPointerCapture(held.pointerId)) pane.releasePointerCapture(held.pointerId);
      if (!held.moving) {
        if (!commit) closeMenu();
        return;
      }
      if (commit && held.preview !== null && !hasLevel(held.preview, held.price)) {
        levels.delete(held.price);
        levels.add(held.preview);
        saveLevels();
      } else {
        held.line.applyOptions({ price: convertPrice(held.price), lineWidth: 1 });
      }
    }

    function refresh() {
      finishDrag();
      closeMenu();
      render();
    }

    pane.addEventListener('pointerdown', event => {
      if (!event.isPrimary) {
        placementPointer = null;
        finishDrag();
        return;
      }
      const y = paneY(event);
      if (y === null || event.button !== 0) return;
      if (placing) {
        placementPointer = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        return;
      }
      let closest = null, distance = hitRadius;
      for (const [price, line] of priceLines) {
        const lineY = series.priceToCoordinate(convertPrice(price));
        if (lineY === null || Math.abs(y - lineY) >= distance) continue;
        distance = Math.abs(y - lineY);
        closest = { price, line };
      }
      if (!closest) return;
      const held = { ...closest, pointerId: event.pointerId, x: event.clientX, y: event.clientY, active: false, moving: false, preview: null };
      held.timer = setTimeout(() => {
        held.active = true;
        pane.setPointerCapture(held.pointerId);
        openMenu(held);
      }, holdMs);
      drag = held;
    }, true);

    pane.addEventListener('pointermove', event => {
      if (placementPointer?.pointerId === event.pointerId &&
          Math.hypot(event.clientX - placementPointer.x, event.clientY - placementPointer.y) > tapSlop) placementPointer = null;
      const held = drag;
      if (!held || held.pointerId !== event.pointerId) return;
      if (!held.active) {
        if (Math.hypot(event.clientX - held.x, event.clientY - held.y) > tapSlop) finishDrag();
        return;
      }
      event.stopImmediatePropagation();
      if (!held.moving) {
        if (Math.abs(event.clientY - held.y) <= dragSlop) return;
        held.moving = true;
        closeMenu();
        pane.classList.add('draggingManualLine');
        held.line.applyOptions({ lineWidth: 2 });
      }
      const bounds = pane.getBoundingClientRect();
      const y = Math.max(0, Math.min(paneHeight(bounds) - 1, event.clientY - bounds.top));
      const price = priceAt(y);
      if (price === null) return;
      held.preview = price;
      held.line.applyOptions({ price: convertPrice(price) });
    }, true);

    // A held line owns the touch movement until the finger is lifted.
    pane.addEventListener('touchmove', event => {
      if (!drag?.active) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { capture: true, passive: false });
    pane.addEventListener('contextmenu', event => {
      if (drag || menuPrice !== null) event.preventDefault();
    });
    pane.addEventListener('pointerup', event => {
      if (placementPointer?.pointerId === event.pointerId) {
        placementPointer = null;
        const y = paneY(event);
        const price = y === null ? null : priceAt(y);
        if (placing && price !== null) {
          setPlacement(false);
          if (!hasLevel(price)) {
            levels.add(price);
            saveLevels();
          }
        }
      }
      if (drag?.pointerId === event.pointerId) finishDrag(true);
    }, true);
    pane.addEventListener('pointercancel', event => {
      if (placementPointer?.pointerId === event.pointerId) placementPointer = null;
      if (drag?.pointerId === event.pointerId) finishDrag();
    }, true);
    pane.addEventListener('pointerleave', () => {
      placementPointer = null;
      if (!drag?.active) finishDrag();
    });

    add.addEventListener('click', () => setPlacement(!placing));
    remove.addEventListener('click', () => {
      const price = menuPrice;
      closeMenu();
      if (levels.delete(price)) saveLevels();
    });
    document.addEventListener('pointerdown', event => {
      if (menuPrice !== null && !menu.contains(event.target)) closeMenu();
    }, true);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      finishDrag();
      closeMenu();
      if (placing) setPlacement(false);
    });
    window.addEventListener('storage', event => {
      if (event.key !== storageKey && event.key !== null) return;
      levels = readLevels();
      refresh();
    });
    render();
    return { refresh };
  }

  return { attach };
})();
