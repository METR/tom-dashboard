/* Dashboard renderer.
 *
 * Everything on the page is driven by data/dashboard.json (tabs and which
 * charts go where) and one JSON file per chart in data/charts/.
 * To add a chart: write data/charts/<id>.json, then list <id> in a tab.
 * See README.md for the chart file format.
 */
(function () {
  'use strict';

  var PALETTE = {
    light: {
      blue: '#257de0', orange: '#f47230', aqua: '#00b894', yellow: '#f2a600',
      magenta: '#ee7fac', green: '#008a17', violet: '#6a4ce2', red: '#ec4647',
      gray: '#878787', ink: '#555555', faint: '#b4b4b4', trend: '#a0a0a0',
      grid: '#e7e7e7', axis: '#c2c2c2', text: '#1a1a1a', text2: '#666666',
      surface: '#ffffff', tip: '#ffffff'
    }
  };
  var FONT = '"IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif';
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var state = { config: null, charts: {}, live: [], tab: null };

  function colors() { return PALETTE.light; }

  function h(tag, attrs) {
    var node = document.createElement(tag);
    var key;
    if (attrs) {
      for (key in attrs) {
        if (key === 'text') node.textContent = attrs[key];
        else if (key === 'style') node.setAttribute('style', attrs[key]);
        else node.setAttribute(key, attrs[key]);
      }
    }
    for (var i = 2; i < arguments.length; i++) {
      var kid = arguments[i];
      if (kid === null || kid === undefined) continue;
      node.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    }
    return node;
  }

  /* Dates are stored as ISO strings and plotted as decimal years. */
  function decimalYear(iso) {
    var d = new Date(iso + 'T00:00:00Z');
    var y = d.getUTCFullYear();
    var start = Date.UTC(y, 0, 1);
    var end = Date.UTC(y + 1, 0, 1);
    return y + (d.getTime() - start) / (end - start);
  }
  function monthYear(iso) {
    var d = new Date(iso + 'T00:00:00Z');
    return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
  }

  function formatValue(v, axis) {
    axis = axis || {};
    var d = axis.decimals;
    if (d === undefined) d = Math.abs(v) < 1 ? 2 : (Math.abs(v) < 10 ? 1 : 0);
    return (axis.prefix || '') + v.toFixed(d) + (axis.suffix || '');
  }
  function formatTick(v, axis) {
    axis = axis || {};
    return (axis.prefix || '') + String(+Number(v).toFixed(3)) + (axis.suffix || '');
  }

  function valueScale(axis, c, opts) {
    axis = axis || {};
    var scale = {
      min: axis.min,
      max: axis.max,
      grid: { color: c.grid },
      border: { display: false },
      ticks: { callback: function (v) { return formatTick(v, axis); } }
    };
    if (axis.scale === 'log') {
      scale.type = 'logarithmic';
      if (axis.ticks) {
        scale.afterBuildTicks = function (a) {
          a.ticks = axis.ticks.map(function (v) { return { value: v }; });
        };
      }
    } else if (axis.step) {
      scale.ticks.stepSize = axis.step;
    }
    if (opts && opts.fixedWidth) scale.afterFit = function (s) { s.width = opts.fixedWidth; };
    if (opts && opts.stacked) scale.stacked = true;
    return scale;
  }

  function tooltipBase(c) {
    return {
      backgroundColor: c.tip, titleColor: c.text, bodyColor: c.text, footerColor: c.text2,
      borderColor: c.axis, borderWidth: 1, padding: 8, boxWidth: 8, boxHeight: 8,
      footerFont: { weight: 'normal' }
    };
  }

  /* Draws the few direct labels a chart asks for, in text ink (never the series colour). */
  var directLabels = {
    id: 'directLabels',
    afterDatasetsDraw: function (chart) {
      var ctx = chart.ctx;
      var c = colors();
      chart.data.datasets.forEach(function (ds, i) {
        if (!ds.directLabels) return;
        var meta = chart.getDatasetMeta(i);
        ds.directLabels.forEach(function (l) {
          var pt = meta.data[l.i];
          if (!pt) return;
          ctx.save();
          ctx.font = '11px ' + FONT;
          ctx.fillStyle = c.text2;
          ctx.textAlign = l.align || 'right';
          ctx.textBaseline = 'middle';
          var lx = pt.x + (l.dx === undefined ? -7 : l.dx), ly = pt.y + (l.dy === undefined ? -9 : l.dy);
          ctx.strokeStyle = c.surface;
          ctx.lineWidth = 3;
          ctx.lineJoin = 'round';
          ctx.strokeText(l.text, lx, ly);
          ctx.fillText(l.text, lx, ly);
          ctx.restore();
        });
      });
    }
  };

  /* Horizontal reference lines, e.g. the two anchor models that fix the ECI
   * scale: "refLines": [{ "y": 130, "label": "Claude 3.5 Sonnet = 130" }]. */
  var refLines = {
    id: 'refLines',
    beforeDatasetsDraw: function (chart) {
      var lines = chart.options.plugins.refLines;
      if (!lines || !lines.length) return;
      var ctx = chart.ctx, area = chart.chartArea, y = chart.scales.y, c = colors();
      lines.forEach(function (l) {
        var py = y.getPixelForValue(l.y);
        if (py < area.top || py > area.bottom) return;
        ctx.save();
        ctx.strokeStyle = c.ink;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(area.left, py);
        ctx.lineTo(area.right, py);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.setLineDash([]);
        ctx.font = '10.5px ' + FONT;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.lineWidth = 3;
        ctx.strokeStyle = c.surface;
        ctx.strokeText(l.label, area.left + 4, py - 2);
        ctx.fillStyle = c.ink;
        ctx.fillText(l.label, area.left + 4, py - 2);
        ctx.restore();
      });
    }
  };

  var barEndLabels = {
    id: 'barEndLabels',
    afterDatasetsDraw: function (chart) {
      var spec = chart.options.plugins.barEndLabels;
      if (!spec || !spec.axis) return;
      var ctx = chart.ctx;
      var c = colors();
      var meta = chart.getDatasetMeta(0);
      ctx.save();
      ctx.font = '11px ' + FONT;
      ctx.fillStyle = c.text2;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      meta.data.forEach(function (bar, i) {
        ctx.fillText(formatValue(chart.data.datasets[0].data[i], spec.axis), bar.x + 6, bar.y);
      });
      ctx.restore();
    }
  };

  function dashFor(series) {
    if (series.role === 'trend') return series.line === 'dotted' ? [2, 3] : [4, 4];
    if (series.line === 'dashed') return [7, 4];
    if (series.line === 'dotted') return [2, 4];
    return [];
  }

  function timeChart(canvas, spec, c) {
    var xAxis = spec.x || {};
    var datasets = spec.series.map(function (s) {
      var trend = s.role === 'trend';
      var color = trend ? c.trend : (c[s.color] || c.blue);
      var primary = s.role === 'primary' || (!s.role && spec.series.length === 1);
      var marker = trend ? 'none' : (s.marker || 'circle');
      var radius = marker === 'none' ? 0 : (marker === 'triangle' || marker === 'diamond' ? 5 : (marker === 'rect' && primary ? 4.5 : (primary ? 3.5 : 2.8)));
      if (s.size && marker !== 'none') radius = s.size;
      var edge = s.outline ? c.ink : c.surface;
      var data = s.points.map(function (p) { return { x: decimalYear(p.t), y: p.y, p: p }; });
      return {
        label: s.name,
        data: data,
        showLine: s.line !== 'none',
        stepped: s.line === 'step' ? 'before' : false,
        borderColor: color,
        borderWidth: trend ? (s.line === 'dotted' ? 1.5 : 1) : (s.width || 2),
        borderDash: dashFor(s),
        pointStyle: marker === 'none' ? 'circle' : (marker === 'diamond' ? 'rectRot' : marker),
        pointRadius: radius,
        pointHoverRadius: radius ? radius + 2 : 0,
        pointHitRadius: radius ? 8 : 0,
        pointBackgroundColor: data.map(function (d) { return d.p.hollow ? c.surface : color; }),
        pointBorderColor: data.map(function (d) { return d.p.hollow ? color : edge; }),
        pointBorderWidth: data.map(function (d) { return d.p.hollow ? 2 : 1; }),
        order: trend ? 9 : (primary ? 1 : 2),
        noTooltip: trend || s.tooltip === false,
        directLabels: spec.hideLabels ? null : s.labels
      };
    });
    return new Chart(canvas, {
      type: 'scatter',
      data: { datasets: datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        layout: { padding: { top: 8, right: 8 } },
        interaction: { mode: 'nearest', intersect: false },
        plugins: {
          legend: { display: false },
          refLines: spec.refLines || [],
          tooltip: Object.assign(tooltipBase(c), {
            filter: function (item) { return !item.dataset.noTooltip; },
            callbacks: {
              title: function (items) {
                if (!items.length) return '';
                var p = items[0].raw.p;
                return items[0].dataset.label + ', ' + (p.period || monthYear(p.t));
              },
              label: function (item) {
                var p = item.raw.p;
                return (p.label ? p.label + ': ' : '') + formatValue(p.y, spec.y) + (p.est ? ' (estimate)' : '');
              }
            }
          })
        },
        scales: {
          x: {
            type: 'linear', min: xAxis.min, max: xAxis.max,
            grid: { display: false }, border: { color: c.axis },
            afterBuildTicks: function (a) {
              var years = [];
              for (var y = Math.ceil(a.min); y <= Math.floor(a.max); y++) years.push({ value: y });
              a.ticks = years;
            },
            ticks: { maxRotation: 0, autoSkip: false, callback: function (v) { return String(v); } }
          },
          y: valueScale(spec.y, c, { fixedWidth: 50 })
        }
      },
      plugins: [refLines, directLabels]
    });
  }

  function barChart(canvas, spec, c) {
    var stacked = !!spec.stacked;
    return new Chart(canvas, {
      type: 'bar',
      data: {
        labels: spec.categories,
        datasets: spec.series.map(function (s) {
          return {
            label: s.name, data: s.values, backgroundColor: c[s.color] || c.blue,
            borderColor: c.surface, borderWidth: 1, borderRadius: 3, maxBarThickness: 26
          };
        })
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        layout: { padding: { top: 8, right: 8 } },
        plugins: {
          legend: { display: false },
          tooltip: Object.assign(tooltipBase(c), {
            mode: 'index', intersect: false,
            callbacks: {
              label: function (item) { return item.dataset.label + ': ' + formatValue(item.raw, spec.y); },
              footer: function (items) {
                if (!stacked || items.length < 2) return '';
                var total = items.reduce(function (a, i) { return a + i.raw; }, 0);
                var shares = items.map(function (i) { return Math.round(100 * i.raw / total) + '%'; });
                return 'Total ' + formatValue(total, spec.y) + ' (' + shares.join(' / ') + ')';
              }
            }
          })
        },
        scales: {
          x: { stacked: stacked, grid: { display: false }, border: { color: c.axis }, ticks: { maxRotation: 0, autoSkip: false } },
          y: valueScale(spec.y, c, { fixedWidth: 50, stacked: stacked })
        }
      }
    });
  }

  function horizontalBarChart(canvas, spec, c) {
    return new Chart(canvas, {
      type: 'bar',
      data: {
        labels: spec.bars.map(function (b) { return b.name; }),
        datasets: [{
          label: spec.valueName || 'Value',
          data: spec.bars.map(function (b) { return b.value; }),
          backgroundColor: spec.bars.map(function (b) { return c[b.color] || c.gray; }),
          borderRadius: 3, barThickness: 14
        }]
      },
      options: {
        indexAxis: 'y', responsive: true, maintainAspectRatio: false, animation: false,
        layout: { padding: { top: 8, right: 40 } },
        plugins: {
          legend: { display: false },
          barEndLabels: { axis: spec.x },
          tooltip: Object.assign(tooltipBase(c), {
            callbacks: { label: function (item) { return formatValue(item.raw, spec.x); } }
          })
        },
        scales: {
          x: valueScale(spec.x, c),
          y: { grid: { display: false }, border: { color: c.axis } }
        }
      },
      plugins: [barEndLabels]
    });
  }

  function legendFor(spec, c) {
    var box = h('div', { class: 'legend' });
    if (spec.kind === 'time') {
      spec.series.forEach(function (s) {
        if (s.legend === false) return;
        if (spec.series.length === 1 && !s.legendText) return;
        var trend = s.role === 'trend';
        var color = trend ? c.trend : (c[s.color] || c.blue);
        var swatch;
        var ring = s.outline ? ';box-shadow:0 0 0 1px ' + c.ink : '';
        if (s.line === 'none' && s.marker === 'triangle') {
          swatch = h('i', { style: 'width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:9px solid ' + color });
        } else if (s.line === 'none' && s.marker === 'rect') {
          swatch = h('i', { style: 'width:8px;height:8px;background:' + color + ring });
        } else if (s.line === 'none' && s.marker === 'diamond') {
          swatch = h('i', { style: 'width:7px;height:7px;transform:rotate(45deg);margin:0 1px;background:' + color + ring });
        } else if (s.line === 'none') {
          swatch = h('i', { style: 'width:9px;height:9px;border-radius:50%;background:' + color + ring });
        } else {
          var style = trend ? (s.line === 'dotted' ? 'dotted' : 'dashed') : (s.line === 'dashed' ? 'dashed' : (s.line === 'dotted' ? 'dotted' : 'solid'));
          swatch = h('i', { style: 'width:18px;border-top:' + (trend ? (s.line === 'dotted' ? 2 : 1) : (s.width || 2)) + 'px ' + style + ' ' + color });
        }
        box.appendChild(h('span', null, swatch, s.legendText || s.name));
      });
      if (spec.hollowMeans) {
        var lead = spec.series.filter(function (s) { return s.role === 'primary'; })[0];
        box.appendChild(h('span', null,
          h('i', { style: 'width:9px;height:9px;border-radius:50%;border:2px solid ' + (lead ? c[lead.color] || c.blue : c.blue) }), spec.hollowMeans));
      }
    } else if (spec.kind === 'bars') {
      spec.series.forEach(function (s) {
        box.appendChild(h('span', null,
          h('i', { style: 'width:10px;height:10px;border-radius:2px;background:' + (c[s.color] || c.blue) }), s.legendText || s.name));
      });
    }
    if (spec.legendNote) box.appendChild(h('span', { text: spec.legendNote }));
    return box;
  }

  function dataTable(spec) {
    var table = h('table', { class: 'data' });
    var head = h('tr');
    var body = h('tbody');
    if (spec.kind === 'time') {
      ['Series', 'When', 'Value', 'Detail'].forEach(function (t, i) {
        head.appendChild(h('th', { scope: 'col', class: i === 2 ? 'num' : '', text: t }));
      });
      spec.series.forEach(function (s) {
        if (s.role === 'trend') return;
        s.points.forEach(function (p) {
          var detail = [p.label, p.est ? 'estimate' : null, p.note].filter(Boolean).join('; ');
          body.appendChild(h('tr', null,
            h('td', { text: s.name }), h('td', { text: p.period || p.t }),
            h('td', { class: 'num', text: formatValue(p.y, spec.y) }), h('td', { text: detail })));
        });
      });
    } else if (spec.kind === 'bars') {
      head.appendChild(h('th', { scope: 'col', text: 'Period' }));
      spec.series.forEach(function (s) { head.appendChild(h('th', { scope: 'col', class: 'num', text: s.name })); });
      spec.categories.forEach(function (cat, i) {
        var row = h('tr', null, h('td', { text: cat }));
        spec.series.forEach(function (s) { row.appendChild(h('td', { class: 'num', text: formatValue(s.values[i], spec.y) })); });
        body.appendChild(row);
      });
    } else {
      ['Item', 'Value', 'Detail'].forEach(function (t, i) {
        head.appendChild(h('th', { scope: 'col', class: i === 1 ? 'num' : '', text: t }));
      });
      spec.bars.forEach(function (b) {
        body.appendChild(h('tr', null, h('td', { text: b.name }),
          h('td', { class: 'num', text: formatValue(b.value, spec.x) }), h('td', { text: b.note || '' })));
      });
    }
    table.appendChild(h('thead', null, head));
    table.appendChild(body);
    return h('div', { class: 'table-scroll' }, table);
  }

  function notesList(items) {
    var ul = h('ul');
    items.forEach(function (n) { ul.appendChild(h('li', { text: n })); });
    return ul;
  }
  function sourcesList(items) {
    var ul = h('ul');
    items.forEach(function (s) {
      ul.appendChild(h('li', null, s.url ? h('a', { href: s.url, text: s.label }) : s.label, s.detail ? ' ' + s.detail : null));
    });
    return ul;
  }

  /* On a tab with linkCharts (Overview), each title links to the first other
   * tab that shows the same chart, scrolled to that chart. */
  function heading(spec, tab) {
    var target = null;
    if (tab && tab.linkCharts) {
      state.config.tabs.some(function (t) {
        if (t.id === tab.id) return false;
        var has = (t.panels || []).some(function (e) { return (typeof e === 'string' ? e : e.chart) === spec.id; });
        if (has) target = t;
        return has;
      });
    }
    if (!target) return h('h2', { text: titleOf(spec) });
    return h('h2', null, h('a', { class: 'title-link', href: '#' + target.id + '/' + spec.id, title: 'Open on the ' + target.title + ' tab' }, titleOf(spec), h('span', { class: 'arrow', 'aria-hidden': 'true', text: ' \u2192' })));
  }

  /* Chart title with its recent growth rate, e.g. "Frontier ECI (+16.5 pts/yr)". */
  function titleOf(spec) { return spec.rate ? spec.title + ' (' + spec.rate + ')' : spec.title; }

  /* Key points in our words, each followed by the verbatim passage(s) that
   * back it. Consecutive quotes with the same point share one bullet. */
  function quotesList(items) {
    var ul = h('ul', { class: 'quotes' });
    var li = null, last = null;
    items.forEach(function (q) {
      if (!li || q.point !== last) {
        li = h('li', null, q.point ? h('p', { class: 'point', text: q.point }) : null);
        ul.appendChild(li);
        last = q.point;
      }
      var cite = h('span', { class: 'cite' }, '\u2014 ', q.url ? h('a', { href: q.url, text: q.source }) : q.source, q.where ? ', ' + q.where : null);
      li.appendChild(h('blockquote', { text: '\u201c' + q.text + '\u201d' }));
      li.appendChild(cite);
    });
    return ul;
  }

  /* One chart panel. A chart may define toggles: checkboxes that show extra
   * series (those with a matching "group") and may widen the axes. */
  function panel(entry, c, tab) {
    var ref = typeof entry === 'string' ? { chart: entry } : entry;
    var base = state.charts[ref.chart];
    if (!base) return h('section', { class: 'panel' }, h('h2', { text: ref.chart }), h('p', { class: 'sub', text: 'Chart file data/charts/' + ref.chart + '.json could not be loaded.' }));
    var height = ref.height || (tab && tab.height) || base.height || 210;
    var toggles = base.toggles || [];
    var shown = {};
    (ref.show || []).forEach(function (id) { shown[id] = true; });

    function effective() {
      var spec = Object.assign({}, base);
      spec.x = Object.assign({}, base.x, ref.x);
      spec.y = Object.assign({}, base.y, ref.y);
      var omit = ref.omit || [];
      if (base.series) spec.series = base.series.filter(function (s) { return (!s.group || shown[s.group]) && omit.indexOf(s.name) < 0; });
      toggles.forEach(function (t) {
        if (!shown[t.id]) return;
        if (t.x) Object.assign(spec.x, t.x);
        if (t.y) Object.assign(spec.y, t.y);
        if (t.hideLabels) spec.hideLabels = true;
      });
      if (tab && tab.compact) spec.hideLabels = true;
      return spec;
    }

    var legendSlot = h('div');
    var wrap = h('div', { class: 'canvas-wrap', style: 'height:' + height + 'px' });
    var tableSlot = h('div');
    var chart = null;

    function draw() {
      var spec = effective();
      if (chart) {
        state.live.splice(state.live.indexOf(chart), 1);
        chart.destroy();
      }
      var canvas = h('canvas', { role: 'img', 'aria-label': spec.alt || spec.title });
      canvas.appendChild(document.createTextNode(spec.alt || spec.title));
      wrap.textContent = '';
      wrap.appendChild(canvas);
      legendSlot.textContent = '';
      legendSlot.appendChild(legendFor(spec, colors()));
      tableSlot.textContent = '';
      tableSlot.appendChild(dataTable(spec));
      var make = spec.kind === 'bars' ? barChart : (spec.kind === 'hbars' ? horizontalBarChart : timeChart);
      chart = make(canvas, spec, colors());
      state.live.push(chart);
    }

    var options = null;
    if (toggles.length) {
      options = h('div', { class: 'options' });
      toggles.forEach(function (t) {
        var box = h('input', { type: 'checkbox' });
        box.checked = !!shown[t.id];
        box.addEventListener('change', function () { shown[t.id] = box.checked; draw(); });
        options.appendChild(h('label', null, box, t.label));
      });
    }

    var more = h('details', { class: 'more' }, h('summary', { text: 'Data and sources' }));
    if (base.subtitle) more.appendChild(h('p', { class: 'about', text: base.subtitle }));
    if (base.quotes && base.quotes.length) { more.appendChild(h('h3', { text: 'Key points' })); more.appendChild(quotesList(base.quotes)); }
    more.appendChild(h('h3', { text: 'Data' }));
    more.appendChild(tableSlot);
    if (base.notes && base.notes.length) { more.appendChild(h('h3', { text: 'Caveats' })); more.appendChild(notesList(base.notes)); }
    if (base.sources && base.sources.length) { more.appendChild(h('h3', { text: 'Sources' })); more.appendChild(sourcesList(base.sources)); }

    var section = h('section', { class: 'panel', id: 'chart-' + base.id },
      heading(base, tab),
      options, legendSlot, wrap, more);
    draw();
    return section;
  }

  function sourcesTab() {
    var list = h('ul', { class: 'sources-list' });
    var seen = {};
    state.config.tabs.forEach(function (tab) {
      (tab.panels || []).forEach(function (entry) {
        var id = typeof entry === 'string' ? entry : entry.chart;
        var spec = state.charts[id];
        if (!spec || seen[id]) return;
        seen[id] = true;
        var item = h('li', null, h('h2', { text: titleOf(spec) }));
        if (spec.quotes && spec.quotes.length) { item.appendChild(h('h3', { text: 'Key points' })); item.appendChild(quotesList(spec.quotes)); }
        if (spec.sources && spec.sources.length) { item.appendChild(h('h3', { text: 'Sources' })); item.appendChild(sourcesList(spec.sources)); }
        if (spec.notes && spec.notes.length) { item.appendChild(h('h3', { text: 'Caveats' })); item.appendChild(notesList(spec.notes)); }
        list.appendChild(item);
      });
    });
    return list;
  }

  function render() {
    var main = document.getElementById('main');
    state.live.forEach(function (chart) { chart.destroy(); });
    state.live = [];
    main.textContent = '';
    var tab = state.config.tabs.filter(function (t) { return t.id === state.tab; })[0] || state.config.tabs[0];
    var c = colors();
    Chart.defaults.font.family = FONT;
    Chart.defaults.font.size = 11;
    Chart.defaults.color = c.text2;

    if (tab.kind === 'sources') {
      main.appendChild(sourcesTab());
    } else {
      var grid = h('div', { class: 'grid' + (tab.compact ? ' compact' : ''), style: '--cols:' + (tab.columns || 2) });
      main.appendChild(grid);
      (tab.panels || []).forEach(function (entry) { grid.appendChild(panel(entry, c, tab)); });
    }
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) {
      b.setAttribute('aria-selected', b.dataset.tab === tab.id ? 'true' : 'false');
      b.tabIndex = b.dataset.tab === tab.id ? 0 : -1;
    });
  }

  function tabFromHash() {
    var id = location.hash.replace(/^#/, '').split('/')[0];
    var known = state.config.tabs.some(function (t) { return t.id === id; });
    return known ? id : state.config.tabs[0].id;
  }

  function buildTabs() {
    var nav = document.getElementById('tabs');
    state.config.tabs.forEach(function (tab) {
      var b = h('button', { type: 'button', role: 'tab', 'data-tab': tab.id, text: tab.title });
      b.addEventListener('click', function () { location.hash = tab.id; });
      nav.appendChild(b);
    });
    nav.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      var buttons = Array.prototype.slice.call(nav.querySelectorAll('button'));
      var i = buttons.indexOf(document.activeElement);
      if (i < 0) return;
      var next = buttons[(i + (e.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length];
      next.focus();
      next.click();
    });
  }

  /* "#capabilities/eci" opens the tab and scrolls to that chart. */
  function scrollToChart() {
    var chart = location.hash.replace(/^#/, '').split('/')[1];
    var node = chart && document.getElementById('chart-' + chart);
    if (node) node.scrollIntoView({ block: 'start' });
    else window.scrollTo(0, 0);
  }

  function getJSON(path) {
    return fetch(path, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(path + ' returned ' + r.status);
      return r.json();
    });
  }

  function start() {
    getJSON('data/dashboard.json').then(function (config) {
      state.config = config;
      document.getElementById('site-title').textContent = config.title;
      document.title = config.title;
      document.getElementById('site-updated').textContent = config.updated ? 'Data last updated ' + config.updated + '.' : '';
      var ids = {};
      config.tabs.forEach(function (t) {
        (t.panels || []).forEach(function (e) { ids[typeof e === 'string' ? e : e.chart] = true; });
      });
      return Promise.all(Object.keys(ids).map(function (id) {
        return getJSON('data/charts/' + id + '.json').then(function (spec) {
          spec.id = id;
          state.charts[id] = spec;
        }).catch(function (err) { console.error(err); });
      }));
    }).then(function () {
      buildTabs();
      state.tab = tabFromHash();
      var fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
      return Promise.race([fontsReady, new Promise(function (res) { setTimeout(res, 1500); })]);
    }).then(function () {
      render();
      scrollToChart();
      window.addEventListener('hashchange', function () {
        var hash = location.hash.replace(/^#/, '');
        if (hash.indexOf('chart-') === 0) return;
        state.tab = tabFromHash();
        render();
        scrollToChart();
      });
    }).catch(function (err) {
      console.error(err);
      document.getElementById('main').textContent = 'The dashboard data could not be loaded (' + err.message + '). If you opened index.html straight from disk, serve the folder over HTTP instead: python3 -m http.server';
    });
  }

  start();
})();
