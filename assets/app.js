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

  var state = { config: null, charts: {}, live: [], tab: null, shared: {} };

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

  /* Percentage to log-odds, clamped to the axis range so 0% and 100% stay drawable. */
  function logit(pct, axis) {
    var lo = axis && axis.min !== undefined ? axis.min : 0.5, hi = axis && axis.max !== undefined ? axis.max : 99.5;
    var q = Math.min(hi, Math.max(lo, pct)) / 100;
    return Math.log(q / (1 - q));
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
    if (axis.scale === 'logit') {
      /* Log-odds axis: values are percentages, drawn at ln(p / (1 - p)) and
       * labelled in per cent. min, max and ticks are given in per cent. */
      scale.min = logit(axis.min === undefined ? 0.5 : axis.min, axis);
      scale.max = logit(axis.max === undefined ? 99.5 : axis.max, axis);
      scale.afterBuildTicks = function (a) {
        a.ticks = (axis.ticks || [1, 5, 20, 50, 80, 95, 99]).map(function (v) { return { value: logit(v, axis) }; });
      };
      scale.ticks.callback = function (v) { return String(+(100 / (1 + Math.exp(-v))).toFixed(1)) + '%'; };
    } else if (axis.scale === 'log') {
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

  /* Confidence-interval whiskers for points that carry "lo" and "hi". */
  var errorBars = {
    id: 'errorBars',
    beforeDatasetsDraw: function (chart) {
      var ctx = chart.ctx, ys = chart.scales.y, area = chart.chartArea;
      chart.data.datasets.forEach(function (ds, i) {
        var meta = chart.getDatasetMeta(i);
        if (meta.hidden || ds.noBars) return;
        ds.data.forEach(function (d, j) {
          if (d.lo === undefined || !meta.data[j]) return;
          var x = meta.data[j].x;
          if (x < area.left || x > area.right) return;
          var y1 = Math.min(area.bottom, ys.getPixelForValue(d.lo)), y2 = Math.max(area.top, ys.getPixelForValue(d.hi));
          ctx.save();
          ctx.strokeStyle = ds.borderColor;
          ctx.globalAlpha = 0.7;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(x, y1); ctx.lineTo(x, y2);
          ctx.moveTo(x - 3, y1); ctx.lineTo(x + 3, y1);
          ctx.moveTo(x - 3, y2); ctx.lineTo(x + 3, y2);
          ctx.stroke();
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

  /* Shaded date ranges behind a time chart, e.g. the two windows a study compares. */
  var bands = {
    id: 'bands',
    beforeDatasetsDraw: function (chart) {
      var list = chart.options.plugins.bands || [];
      if (!list.length) return;
      var ctx = chart.ctx, area = chart.chartArea, x = chart.scales.x, c = colors();
      list.forEach(function (b, i) {
        var x0 = Math.max(area.left, x.getPixelForValue(decimalYear(b.from)));
        var x1 = Math.min(area.right, x.getPixelForValue(decimalYear(b.to)));
        if (x1 <= x0) return;
        ctx.save();
        ctx.globalAlpha = i % 2 ? 0.16 : 0.09;
        ctx.fillStyle = c[b.color] || c.violet;
        ctx.fillRect(x0, area.top, x1 - x0, area.bottom - area.top);
        ctx.globalAlpha = 1;
        if (b.label) {
          ctx.font = '10px ' + FONT;
          ctx.fillStyle = c.text2;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillText(b.label, (x0 + x1) / 2, area.top + 2);
        }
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
    var xy = spec.kind === 'xy';
    var isLogit = spec.y && spec.y.scale === 'logit';
    function ty(v) { return isLogit ? logit(v, spec.y) : v; }
    var datasets = spec.series.map(function (s) {
      var trend = s.role === 'trend';
      var color = trend ? c.trend : (c[s.color] || c.blue);
      var primary = s.role === 'primary' || (!s.role && spec.series.length === 1);
      var marker = trend ? 'none' : (s.marker || 'circle');
      var radius = marker === 'none' ? 0 : (marker === 'triangle' || marker === 'diamond' ? 5 : (marker === 'rect' && primary ? 4.5 : (primary ? 3.5 : 2.8)));
      if (s.size && marker !== 'none') radius = s.size;
      var edge = s.outline ? c.ink : c.surface;
      var data = s.points.map(function (p) {
        var d = { x: xy ? p.x : decimalYear(p.t), y: ty(p.y), p: p };
        if (p.lo !== undefined && p.hi !== undefined) { d.lo = ty(p.lo); d.hi = ty(p.hi); }
        return d;
      });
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
        noBars: s.bars === false,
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
          refLines: (spec.refLines || []).map(function (l) { return { y: ty(l.y), label: l.label }; }),
          bands: spec.bands || [],
          tooltip: Object.assign(tooltipBase(c), {
            filter: function (item) { return !item.dataset.noTooltip; },
            callbacks: {
              title: function (items) {
                if (!items.length) return '';
                var p = items[0].raw.p;
                return items[0].dataset.label + ', ' + (p.period || (xy ? formatValue(p.x, xAxis) : monthYear(p.t)));
              },
              label: function (item) {
                var p = item.raw.p;
                var ci = p.lo !== undefined && p.hi !== undefined ? ' (95% CI ' + formatValue(p.lo, spec.y) + ' to ' + formatValue(p.hi, spec.y) + ')' : '';
                return (p.label ? p.label + ': ' : '') + formatValue(p.y, spec.y) + ci + (p.est ? ' (estimate)' : '');
              }
            }
          })
        },
        scales: {
          x: xy ? Object.assign(valueScale(xAxis, c), { grid: { display: false }, border: { color: c.axis }, title: { display: !!xAxis.title, text: xAxis.title || '' } }) : {
            type: 'linear', min: xAxis.min, max: xAxis.max,
            grid: { display: false }, border: { color: c.axis },
            afterBuildTicks: function (a) {
              var years = [];
              for (var y = Math.ceil(a.min); y <= Math.floor(a.max); y++) years.push({ value: y });
              a.ticks = years;
            },
            ticks: { maxRotation: 0, autoSkip: false, callback: function (v) { return String(v); } }
          },
          y: (function () {
            var ys = valueScale(spec.y, c, spec.y && spec.y.hideTicks ? null : { fixedWidth: 50 });
            if (spec.y && spec.y.title) ys.title = { display: true, text: spec.y.title, color: c.text2, font: { size: 11 } };
            if (spec.y && spec.y.hideTicks) ys.ticks = Object.assign({}, ys.ticks, { display: false });
            return ys;
          })()
        }
      },
      plugins: [bands, refLines, errorBars, directLabels]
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
    if (spec.kind === 'time' || spec.kind === 'xy') {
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

  /* The chart already shows the values (hover for exact numbers), so the
   * table lists only points that are estimated, derived or need explaining. */
  function dataTable(spec) {
    var rows = [];
    if (spec.kind === 'time' || spec.kind === 'xy') {
      spec.series.forEach(function (s) {
        if (s.role === 'trend') return;
        s.points.forEach(function (p) {
          if (!p.est && !p.note) return;
          rows.push([s.name + (p.label ? ': ' + p.label : ''), p.period || p.t || '', formatValue(p.y, spec.y),
            [p.est ? 'Estimate' : null, p.note].filter(Boolean).join('. ')]);
        });
      });
    } else if (spec.kind === 'hbars') {
      spec.bars.forEach(function (b) { if (b.note) rows.push([b.name, '', formatValue(b.value, spec.x), b.note]); });
    }
    if (!rows.length) return document.createDocumentFragment();
    var table = h('table', { class: 'data' });
    var head = h('tr');
    ['Point', 'When', 'Value', 'How it was obtained'].forEach(function (t, i) {
      head.appendChild(h('th', { scope: 'col', class: i === 2 ? 'num' : '', text: t }));
    });
    var body = h('tbody');
    rows.forEach(function (r) {
      body.appendChild(h('tr', null, h('td', { text: r[0] }), h('td', { text: r[1] }), h('td', { class: 'num', text: r[2] }), h('td', { text: r[3] })));
    });
    table.appendChild(h('thead', null, head));
    table.appendChild(body);
    var box = document.createDocumentFragment();
    box.appendChild(h('h3', { text: 'Estimated and derived points' }));
    box.appendChild(h('div', { class: 'table-scroll' }, table));
    return box;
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

  /* Optional box at the top of a tab: a short account of an argument, each
   * point backed by a quote, plus a key to the colours used on the tab. */
  function summaryBox(sum) {
    var c = colors();
    var box = h('section', { class: 'summary' }, h('h2', { text: sum.title }));
    if (sum.key && sum.key.length) {
      var key = h('div', { class: 'legend' });
      sum.key.forEach(function (k) {
        key.appendChild(h('span', null, h('i', { style: 'width:10px;height:10px;border-radius:2px;background:' + (c[k.color] || c.gray) }), k.text));
      });
      box.appendChild(key);
    }
    if (sum.quotes && sum.quotes.length) box.appendChild(quotesList(sum.quotes));
    if (sum.sources && sum.sources.length) { box.appendChild(h('h3', { text: 'Sources' })); box.appendChild(sourcesList(sum.sources)); }
    return box;
  }

  /* One chart panel. A chart may define toggles: checkboxes that show extra
   * series (those with a matching "group") and may widen the axes. */
  function panel(entry, c, tab) {
    var ref = typeof entry === 'string' ? { chart: entry } : entry;
    var base = state.charts[ref.chart];
    if (!base) return h('section', { class: 'panel' }, h('h2', { text: ref.chart }), h('p', { class: 'sub', text: 'Chart file data/charts/' + ref.chart + '.json could not be loaded.' }));
    var height = ref.height || (tab && tab.height) || base.height || 170;
    var toggles = base.toggles || [];
    var zoomed = false;
    var shown = {};
    (ref.show || []).forEach(function (id) { shown[id] = true; });
    /* A "shared" toggle applies to every chart that has it, across the tab. */
    toggles.forEach(function (t) { if (t.shared && state.shared[t.id]) shown[t.id] = true; });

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
      if (tab && tab.hideLabels && !zoomed) spec.hideLabels = true;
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
        box.addEventListener('change', function () {
          shown[t.id] = box.checked;
          if (!t.shared) { draw(); return; }
          state.shared[t.id] = box.checked;
          var at = window.scrollY;
          render();
          window.scrollTo(0, at);
        });
        options.appendChild(h('label', null, box, t.label));
      });
    }

    /* Sources come first, then our key points with quotes, then only the
     * points a reader cannot check from the chart alone, then caveats. */
    var more = h('details', { class: 'more' }, h('summary', { text: 'Data and sources' }));
    if (base.sources && base.sources.length) { more.appendChild(h('h3', { text: 'Sources' })); more.appendChild(sourcesList(base.sources)); }
    if (base.subtitle) more.appendChild(h('p', { class: 'about', text: base.subtitle }));
    if (base.quotes && base.quotes.length) { more.appendChild(h('h3', { text: 'Key points' })); more.appendChild(quotesList(base.quotes)); }
    more.appendChild(tableSlot);
    if (base.notes && base.notes.length) { more.appendChild(h('h3', { text: 'Caveats' })); more.appendChild(notesList(base.notes)); }

    /* Zoom: the panel fills the window; Escape or the button returns it. */
    var zoom = h('button', { class: 'zoom', type: 'button', title: 'Full screen', 'aria-label': 'Show this chart full screen', text: '\u2922' });
    function setZoom(on) {
      zoomed = on;
      section.classList.toggle('zoomed', on);
      document.body.classList.toggle('has-zoom', on);
      wrap.style.height = on ? '' : height + 'px';
      zoom.textContent = on ? '\u2715' : '\u2922';
      zoom.title = on ? 'Close (Esc)' : 'Full screen';
      zoom.setAttribute('aria-label', on ? 'Close full screen' : 'Show this chart full screen');
      draw();
    }
    zoom.addEventListener('click', function () { setZoom(!zoomed); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && zoomed && section.isConnected) setZoom(false); });

    var section = h('section', { class: 'panel', id: 'chart-' + base.id },
      h('div', { class: 'panel-head' }, heading(base, tab), zoom),
      wrap, legendSlot, options, more);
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

    var top = tab.parent || tab.id;
    var family = state.config.tabs.filter(function (t) { return t.id === top || t.parent === top; });
    if (family.length > 1) {
      var sub = h('nav', { class: 'subtabs', 'aria-label': 'Sections of this tab' });
      family.forEach(function (t) {
        var b = h('button', { type: 'button', 'aria-pressed': t.id === tab.id ? 'true' : 'false', text: t.subtitle || t.title });
        b.addEventListener('click', function () { location.hash = t.id; });
        sub.appendChild(b);
      });
      main.appendChild(sub);
    }

    if (tab.kind === 'sources') {
      main.appendChild(sourcesTab());
    } else {
      if (tab.summary) main.appendChild(summaryBox(tab.summary));
      var grid = h('div', { class: 'grid', style: '--cols:' + (tab.columns || 3) });
      main.appendChild(grid);
      (tab.panels || []).forEach(function (entry) { grid.appendChild(panel(entry, c, tab)); });
    }
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) {
      b.setAttribute('aria-selected', b.dataset.tab === top ? 'true' : 'false');
      b.tabIndex = b.dataset.tab === top ? 0 : -1;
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
      if (tab.parent) return;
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
