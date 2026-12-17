// Degree-plan model: parsed DARS -> requirement choices, prerequisite graph and a quarter-by-quarter plan.
// Contract: INTERFACE.md. Depends on COURSES (data/ucla-courses.js), GRADES (data/ucla-instructors.js) and DARS (parser.js).
(function (g) {
  const env = typeof module !== 'undefined' ? Object.assign({}, require('./data/ucla-courses.js'), require('./data/ucla-instructors.js'), require('./parser.js')) : g;
  const { COURSES, DARS } = env, GRADES = env.GRADES || { c: {} };
  // Share of past letter grades that were A+/A/A- for `code`. For the term GRADES lists instructors for ('WI27' = '27W'), `a` is
  // the best listed instructor's own figure in that course; otherwise, or when none of them has taught it, the all-instructor figure.
  // GRADES starts with only the next term's instructor names; setGrades adds the figures for one course from uclagrades.com's rows
  // (https://www.uclagrades.com/data/courses/<subject>/<number>.json), which the UI fetches when the course is first shown.
  const LETTER = new Set(['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'D-', 'F']); // P/NP, S/U, I, DR... are left out
  const profKey = name => { const [last, rest = ''] = String(name).toUpperCase().split(','); return last.trim() + ',' + rest.trim()[0]; }; // "KERANEN,J"
  function gradeStat(rows) {
    const cells = {}; // a co-taught section repeats its rows once per instructor: count each term + section + grade once
    for (const r of rows) if (LETTER.has(r.gradeOffered)) cells[`${r.enrollmentTerm}|${r.sectionNumber}|${r.gradeOffered}`] = r;
    let a = 0, n = 0;
    for (const r of Object.values(cells)) { n += +r.gradeCount; if (r.gradeOffered[0] === 'A') a += +r.gradeCount; }
    return n >= 10 ? { a: Math.round(100 * a / n), n } : {}; // under 10 letter grades is noise (a 6-person seminar)
  }
  function setGrades(code, rows) {
    const e = GRADES.c[code] || {};
    return GRADES.c[code] = { ...e, ...gradeStat(rows), ...(e.p && { p: e.p.map(p => ({ ...p, ...gradeStat(rows.filter(r => profKey(r.instructorName) === profKey(p.name))) })) }) };
  }
  // Is `code` (whose history says it runs in the quarters `off`: 'FWS' letters, '?' = any) offered in term index ti? For a term
  // the Schedule of Classes has published (GRADES.listed) the answer is the schedule itself: listed or not. For any other term,
  // and for a subject the published term has nothing from yet, it is the quarters the course has run in.
  const qOf = t => 'FWSU'[((t % 4) + 4) % 4], subjOf = c => c.slice(0, c.lastIndexOf(' ')), sets = new Map();
  const listedSet = ti => {
    const a = qOf(ti) !== 'U' && (GRADES.listed || {})[DARS.termName(ti).slice(2) + qOf(ti)];
    if (a && !sets.has(a)) sets.set(a, { codes: new Set(a), subjects: new Set(a.map(subjOf)) });
    return a ? sets.get(a) : null;
  };
  function offeredAt(code, off, ti) {
    if (off === '?') return true;
    const L = COURSES[code] && listedSet(ti);
    return L && L.subjects.has(subjOf(code)) ? L.codes.has(code) : (off || '').includes(qOf(ti));
  }
  // Seats in the term GRADES covers, as of GRADES.asOf: 'full' (no open section, no waitlist), 'waitlist' (none open, a waitlist is), else null.
  const SEAT = { full: 'full', wait: 'waitlist' };
  const seatsFor = (code, term) => term && GRADES.term === term.slice(2) + term[0] && SEAT[(GRADES.c[code] || {}).st] || null;
  function gradeFor(code, term) {
    const e = GRADES.c[code]; if (!e) return null;
    // the best listed instructor is one you can still get: open before waitlist before full, then most A's
    const ps = term && GRADES.term === term.slice(2) + term[0] && e.p || [], tier = p => ['wait', 'full'].indexOf(p.st) + 1;
    const best = ps.filter(p => p.n).sort((x, y) => tier(x) - tier(y) || y.a - x.a)[0];
    if (!best && !e.n) return null;
    const all = e.n ? `all instructors ${e.a}%` : '';
    return { a: best ? best.a : e.a, n: best ? best.n : e.n, prof: best ? best.name : null, profs: ps,
      text: "A's: " + (ps.length ? ps.map(p => `${p.name} ${p.n ? p.a + '%' : 'no past grades'}${p.st ? ` (${SEAT[p.st]})` : ''}`).concat(all || []).join(', ') : all) };
  }
  const EW = /ETHICS|WRITING|DIVERSITY|AMERICAN HISTORY/; // requirements a course used elsewhere also satisfies
  // GE-style lists (hundreds of options) stay as searchable slots in their own area instead of choice nodes
  const BIGLIST = /FOUNDATIONS OF|GENERAL EDUCATION|\bGE\b|DIVERSITY|WRITING II|ENGINEERING WRITING|QUANTITATIVE REASONING|FOREIGN LANGUAGE|LANGUAGE REQUIREMENT/;
  const numOf = n => parseInt(String(n).replace(/^\D+/, ''), 10);
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

  // ranges and wildcards ("PSYCH 110 TO 199", "PSYCH 1@@" = 100-199, "SPAN @" = any) expand against COURSES
  let table = null;
  function expand(o) {
    table = table || Object.keys(COURSES).map(k => [k, DARS.splitCode(k)]).filter(x => x[1]);
    const w = o.wildcard && o.wildcard.replace(/[^@\d]/g, ''), re = w && (/^@*$/.test(w) ? /./ : new RegExp('^' + w.replace(/@/g, '\\d') + '$'));
    return table.filter(([, sc]) => sc.dept === o.dept && (re ? re.test(String(numOf(sc.num))) : numOf(sc.num) >= numOf(o.num) && numOf(sc.num) <= numOf(o.to))).map(x => x[0]);
  }

  function build(parsed, opts = {}) {
    parsed = unenroll(parsed, opts.drops);
    const per = opts.perQuarter || 4, choices = opts.choices || {}, warnings = [];
    // done/ip only (failed, withdrawn, incomplete attempts do not count); AP/transfer credit arrives already mapped by the parser (`via`)
    const st = t => t.status || (t.grade === 'IP' ? 'ip' : 'done');
    // A requirement the audit counts as complete with a course its title does not name ("STATISTICS 12, 13, OR LIFE SCIENCE 40"
    // met by transfer STATS 10): the named courses count as met prerequisites, so the plan never asks for one of them again.
    // ponytail: title departments are matched to subject codes by their first 4 letters (STATISTICS -> STATS); DARS prints no exact map.
    table = table || Object.keys(COURSES).map(k => [k, DARS.splitCode(k)]).filter(x => x[1]);
    const key4 = s => s.replace(/[^A-Z]/g, '').slice(0, 4);
    for (const s of parsed.satisfied || []) {
      const named = [], src = s.taken.find(c => parsed.taken[c] && st(parsed.taken[c]) === 'done');
      s.name.replace(/([A-Z][A-Z& ]*?) (\d+[A-Z]*(?:(?:, OR |, | OR | AND )\d+[A-Z]*)*)(?![A-Z0-9])/g, (_, d, nums) => {
        const ns = nums.split(/, OR |, | OR | AND /);
        for (let w = d.split(' '); w.length; w.shift()) {
          const hit = table.filter(([, sc]) => key4(w.join(' ')).length === 4 && key4(sc.dept) === key4(w.join(' ')) && ns.includes(sc.num)).map(x => x[0]);
          if (hit.length) { named.push(...hit); break; }
        }
      });
      if (src && named.length && !named.some(c => parsed.taken[c]))
        for (const c of named) parsed.taken[c] = Object.assign({}, parsed.taken[src], { subst: src });
    }
    const taken = {};
    for (const [c, t] of Object.entries(parsed.taken)) if (['done', 'ip'].includes(st(t))) taken[c] = t;
    // Current term: the earliest quarter you have in-progress classes in that is not over yet, else the audit date's quarter.
    // A quarter is over once a final grade of it is posted, or the audit is dated after its finals week (FA26 on a 12/16/2026
    // audit, even with one grade still pending), so winter break already counts as winter.
    // ponytail: finals end dates are approximate (Dec 14, Mar 22, Jun 14, Sep 15); grades posted are the firmer signal.
    const END = { FA: [11, 14], WI: [2, 22], SP: [5, 14], SU: [8, 15] }, ad = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(parsed.student.auditDate || '');
    const over = term => Object.values(parsed.taken).some(x => x.term === term && ['done', 'failed', 'incomplete'].includes(st(x)) && !x.via) ||
      !!ad && Date.UTC(+ad[3], ad[1] - 1, +ad[2]) > Date.UTC(2000 + +term.slice(2), ...END[term.slice(0, 2)]);
    const ipTerms = [...new Set(Object.values(taken).filter(x => st(x) === 'ip' && !x.subst && DARS.termIndex(x.term) != null).map(x => x.term))];
    const nowTerm = ipTerms.sort((a, b) => DARS.termIndex(a) - DARS.termIndex(b)).find(t => !over(t)) || parsed.currentTerm, t0 = DARS.termIndex(nowTerm);
    const qOk = t => opts.useSummer || 'FWSU'[t % 4] !== 'U';
    // a class you are enrolled in, dragged to another quarter (opts.pins): taken as if enrolled for that quarter instead
    // opts.force[code]: a move the user bypassed the checks for. It lands in its quarter whatever the offerings, prerequisites,
    // conflicts or summer setting say; only a quarter before the current one is still refused.
    const FORCE = new Set(Object.keys(opts.force || {}).filter(c => (opts.pins || {})[c]));
    const movedEnrolled = new Set();
    for (const [c, term] of Object.entries(opts.pins || {})) {
      const t = taken[c]; if (!t || st(t) !== 'ip' || t.subst) continue;
      const ti = DARS.termIndex(term), off = COURSES[c] ? COURSES[c].off : '?';
      if (FORCE.has(c) && ti != null && ti >= t0) { taken[c] = Object.assign({}, t, { term, movedFrom: t.term, forced: true }); movedEnrolled.add(c); }
      else if (ti == null || ti < t0 || !qOk(ti)) warnings.push(`Ignored your move of ${c} to ${term}: not a quarter the plan uses.`);
      else if (!offeredAt(c, off, ti)) warnings.push(`Ignored your move of ${c} to ${term}: it is not offered then.`);
      else { taken[c] = Object.assign({}, t, { term, movedFrom: t.term }); movedEnrolled.add(c); }
    }
    // enrolled ahead: registered for a quarter after the audit's current one (WI27 on a FA26 audit). Not in progress yet, and not a
    // finished prerequisite for anything until that quarter is over.
    const later = c => taken[c] && st(taken[c]) === 'ip' && DARS.termIndex(taken[c].movedFrom || taken[c].term) > DARS.termIndex(parsed.currentTerm); // the audit's own term: a move never changes it
    const chosenBy = new Map(); // code -> groupKey that plans it

    // count checks: compare against the itemized groups of the section right before
    parsed.sections.forEach((s, i) => s.groups.forEach(gr => {
      if (gr.options.length || !i || gr.unitsOnly) return;
      const m = parsed.sections[i - 1].groups.reduce((n, x) => n + (x.options.length ? x.needCourses : 0), 0);
      if (gr.needCourses > m) warnings.push(`The audit's course-count check "${gr.name}" wants ${gr.needCourses} more courses, but the itemized requirements only add up to ${m}. Ask your counselor which extra course counts.`);
    }));

    // groups in document order, options expanded up front
    const groups = [], bySection = [];
    for (const s of parsed.sections) {
      const sec = [];
      s.groups.forEach((gr, i) => {
        if (!gr.options.length && !gr.undeclared) return;
        const slots = [], all = [];
        for (const o of gr.options) {
          const codes = o.to || o.wildcard ? expand(o) : o.alts;
          all.push(...codes);
          if (o.to || o.wildcard) codes.forEach(c => slots.push([c])); else if (codes.length) slots.push(codes);
        }
        const notFrom = new Set(gr.notFrom.concat(...(gr.notFromRanges || []).map(expand)));
        const options = [...new Set(all)].filter(c => !notFrom.has(c)); // NOT FROM courses are never offered
        const out = { key: s.title + '|' + gr.name + '|' + i, section: s.title, name: gr.name, need: gr.needCourses, taken: gr.taken,
          chosen: [], alternatives: [], placeholder: !gr.undeclared && (BIGLIST.test(s.title) || options.length > 60 || !all.some(c => COURSES[c])), choice: false, undeclared: !!gr.undeclared, undecided: false, optionCount: options.length, options, selected: true, altGroupKeys: [],
          _slots: slots, _notFrom: [...notFrom], _all: options, _orPrev: !!gr.orPrev, _ew: EW.test(s.title), _writing: /WRITING/.test(s.title),
          _slotUnits: gr.needUnits && gr.needCourses ? gr.needUnits / gr.needCourses : 4 };
        sec.push(out); groups.push(out);
      });
      if (sec.length) bySection.push({ s, sec });
    }
    const gName = key => (groups.find(x => x.key === key) || { name: key.split('|').pop() }).name; // a sub-group key may not exist yet
    const nameOf = key => gName(key).toLowerCase();
    // exclusive picks: a course pinned for one requirement is no option anywhere else, whatever the document order.
    // Pins in "A OR B" sub-groups (key = parent key + '|...') belong to their parent. A course pinned twice keeps its first pin.
    const pickedBy = new Map(), own = (gr, k) => k === gr.key || k.startsWith(gr.key + '|');
    for (const gr of groups) for (const [k, cs] of Object.entries(choices)) if (own(gr, k)) for (const c of cs) {
      if (!gr.options.includes(c)) continue;
      const was = pickedBy.get(c);
      if (!was) pickedBy.set(c, k);
      else if (was !== k) warnings.push(`${c} was selected for both ${gName(was)} and ${gName(k)}; it is kept for ${gName(was)} only.`);
    }
    const pickedElse = (gr, c) => pickedBy.has(c) && !own(gr, pickedBy.get(c));
    for (const gr of groups) { gr.options = gr.options.filter(c => !pickedElse(gr, c)); gr.optionCount = gr.options.length; }
    const writingGroups = groups.filter(x => x._writing);
    const writingOpen = () => writingGroups.some(w => !w.chosen.length && !(choices[w.key] || []).length);
    // "ready" = every prereq is done, in progress or pinned (not merely planned)
    const pinned = new Set(pickedBy.keys());
    const met = c => !!taken[c] && !later(c) || pinned.has(c);

    // unmet transitive prereqs; OR-groups take the cheapest alternative
    function unmet(code) {
      const out = new Set(), c = COURSES[code];
      if (!c) return out;
      for (const grp of c.pre) {
        if (grp.some(met)) continue;
        let best = null;
        for (const a of grp) { const s = unmet(a); s.add(a); s.cost = s.size + (COURSES[a] && COURSES[a].off === '' ? 0.5 : 0); if (!best || s.cost < best.cost) best = s; }
        best.forEach(x => out.add(x));
      }
      return out;
    }
    const cmpCode = (a, b) => { const x = DARS.splitCode(a) || { dept: a, num: '' }, y = DARS.splitCode(b) || { dept: b, num: '' }; return x.dept.localeCompare(y.dept) || (numOf(x.num) || 0) - (numOf(y.num) || 0) || a.localeCompare(b); };
    // overlap info only (ethics/writing double counting); never used to choose
    function extras(code, gr) {
      const c = COURSES[code], by = chosenBy.get(code), w = [];
      if (gr._ew && by && by !== gr.key) w.push(`already planned for ${nameOf(by)}, counts for both`);
      else if (c && c.w2 && !gr._writing) w.push(gr._ew && !gr._writing && writingOpen() ? 'also satisfies Engineering Writing' : 'writing credit');
      return w;
    }
    function facts(code, gr) {
      const c = COURSES[code];
      if (!c) return { code, ready: false, unmet: 0, why: ['not in course database'].concat(extras(code, gr)).join('; '), _k: 1 };
      const u = [...unmet(code)];
      return { code, ready: !u.length, unmet: u.length, _k: 0,
        why: [u.length ? `needs ${plural(u.length, 'prereq')}: ${u.join(', ')}` : c.pre.length ? 'prereqs met' : 'no prereqs'].concat(extras(code, gr)).join('; ') };
    }
    const byReadiness = (a, b) => b.ready - a.ready || a._k - b._k || a.unmet - b.unmet || cmpCode(a.code, b.code);

    function choose(gr) {
      const pins = (choices[gr.key] || []).filter(c => gr.options.includes(c) && pickedBy.get(c) === gr.key);
      gr.chosen = pins.map(c => ({ code: c, auto: false, why: gr.placeholder ? 'selected by you' : 'selected by you; ' + facts(c, gr).why }));
      const k = Math.max(0, gr.need - pins.length);
      if (gr.undeclared) { // TBA not declared yet: nothing to list, but the plan must still hold the courses
        gr.choice = true; gr._open = k;
        warnings.push(`${gr.section}: no technical breadth area is declared, so the plan holds ${plural(k, 'open slot')}. Declare one at my.engineering.ucla.edu and re-export the audit.`);
        return;
      }
      // ethics/writing: a course picked or already required elsewhere that is on this list satisfies it outright
      // (a lab that also counts for Writing II); picks first. A course picked elsewhere is never offered here.
      const already = gr._ew ? gr._all.filter(c => !pins.includes(c) && (pickedElse(gr, c) || chosenBy.has(c) && chosenBy.get(c) !== gr.key))
        .sort((a, b) => pickedElse(gr, b) - pickedElse(gr, a)).slice(0, k) : [];
      if (already.length && already.length >= k) {
        for (const c of already) gr.chosen.push({ code: c, auto: true, why: pickedElse(gr, c) ? `selected for ${nameOf(pickedBy.get(c))}; it is on this list, so it counts here too`
          : `already required for ${nameOf(chosenBy.get(c))}; it is on this list, so it counts here too` });
        gr._byPick = already.some(c => pickedElse(gr, c));
        gr.placeholder = false;
      } else if (gr.placeholder) {
        for (let i = 1; i <= k; i++) gr.chosen.push({ code: 'GE: ' + gr.name + (k > 1 ? ' #' + i : ''), auto: true, why: 'Select any approved course from this list; the plan holds a slot for it.' });
      } else {
        // viable = not excluded, not already used (ethics/writing may double count), not known to be never offered
        const ok = c => !gr._notFrom.includes(c) && !taken[c] && !pickedElse(gr, c) && (gr._ew || !chosenBy.has(c));
        const never = c => COURSES[c] && COURSES[c].off === '';
        const slots = gr._slots.filter(sl => !sl.some(c => pins.includes(c)))
          .map(sl => ({ v: sl.filter(c => ok(c) && !never(c)), off: sl.filter(c => ok(c) && never(c)) })).filter(sl => sl.v.length);
        // same rule per slot
        const overlap = gr._ew ? slots.map(sl => sl.v.find(c => chosenBy.has(c) && chosenBy.get(c) !== gr.key)).filter(Boolean) : [];
        if (overlap.length && overlap.length >= k) {
          for (const c of overlap.slice(0, k)) gr.chosen.push({ code: c, auto: true, why: `already required for ${nameOf(chosenBy.get(c))}; it is on this list, so it counts here too` });
        } else if (slots.length > k) { // the owner decides: only pins are chosen, every viable option is listed
          gr.choice = true;
          gr.alternatives = slots.flatMap(sl => sl.v).map(c => facts(c, gr)).sort(byReadiness).map(({ code, ready, unmet, why }) => ({ code, ready, unmet, why }));
          gr._open = k;
        } else {
          if (slots.length < k) warnings.push(`${gr.name}: audit lists fewer options than it needs (${pins.length + slots.length} of ${gr.need}).`);
          const n = pins.length + slots.length;
          for (const sl of slots) {
            if (sl.v.length === 1) {
              gr.chosen.push({ code: sl.v[0], auto: true, why: [`required: ${n} of ${n}`].concat(sl.off.length ? [sl.off.join(', ') + ' not offered recently'] : [], extras(sl.v[0], gr)).join('; ') });
              continue;
            }
            // "A OR B" with both offered: that slot is its own pick-1 choice
            const sub = Object.assign({}, gr, { key: gr.key + '|' + sl.v.join(' OR '), name: sl.v.join(' OR '), need: 1, taken: [], options: sl.v, optionCount: sl.v.length,
              _slots: sl.v.map(c => [c]), _notFrom: [], _slotUnits: COURSES[sl.v[0]].u, _parent: gr });
            groups.splice(groups.indexOf(gr) + 1, 0, sub);
            choose(sub);
          }
        }
      }
      for (const c of gr.chosen) if (!chosenBy.has(c.code)) chosenBy.set(c.code, gr.key);
    }
    const groupUnits = x => x.placeholder || x.choice ? x._slotUnits * x.need : x.chosen.reduce((u, c) => u + ((COURSES[c.code] || {}).u || 4), 0);
    const altSlots = [], pathChoices = []; // one path choice per alternative set; CHOOSE slot per missing pick
    const dept = c => (DARS.splitCode(c) || {}).dept;
    const joinCodes = cs => cs.map((c, i) => i && dept(c) && dept(c) === dept(cs[i - 1]) ? c.slice(dept(c).length + 1) : c).join(' + ');
    function resolve(set, k, sTitle) {
      const key = set[0].key, keys = set.map(x => x.key);
      // explicit path pick first, then groups the user pinned a course in
      const want = (choices['path:' + key] || []).filter(gk => keys.includes(gk));
      const pinnedIn = set.filter(x => x._byPick || [...pickedBy.values()].some(k => own(x, k))).map(x => x.key);
      const pickedKeys = [...new Set(want.concat(pinnedIn))].slice(0, k), pickedSet = set.filter(x => pickedKeys.includes(x.key));
      for (const x of set) {
        x.selected = pickedSet.includes(x);
        x.altGroupKeys = set.filter(y => y !== x).map(y => y.key);
        x.undecided = !x.selected && pickedSet.length < k;
        if (!x.selected) for (const [c, key] of chosenBy) if (key === x.key) chosenBy.delete(c);
      }
      // title: common leading words of the path names (>= 2 words), else the section title
      const words = set.map(x => x.name.split(' '));
      let n = 0; while (n < words[0].length && words.every(w => w[n] === words[0][n])) n++;
      const title = n >= 2 ? words[0].slice(0, n).join(' ') : sTitle;
      const paths = set.map(x => {
        const choice = x.choice || x.placeholder, courses = x.chosen.filter(c => !choice || !c.auto).map(c => c.code);
        // a choice path not yet pinned is judged by its best option
        // otherwise: distinct missing prereqs outside the path (177B needing 177A of the same path is not a gap)
        const miss = new Set(courses.flatMap(c => [...unmet(c)]).filter(c => !courses.includes(c)));
        const um = x.placeholder ? 0 : choice && !courses.length ? Math.min(...x.alternatives.map(a => a.unmet).concat(x.alternatives.length ? [] : [0])) : miss.size;
        const rest = x.name.split(' ').slice(n).join(' ') || x.name.split(' ').pop();
        return { groupKey: x.key, name: x.name, courses, units: groupUnits(x), choice, need: x.need, placeholder: x.placeholder,
          ready: !um, unmet: um,
          summary: choice ? `select ${x.need} of ${x.placeholder ? x.optionCount : x.chosen.length + x.alternatives.length} from ${rest} list` : joinCodes(courses) };
      });
      pathChoices.push({ key, section: sTitle, title, pick: k, paths, chosenPaths: pickedSet.map(x => x.key) });
      const rest = set.filter(x => !x.selected), units = Math.min(...rest.map(groupUnits));
      const what = paths.filter(p => !pickedKeys.includes(p.groupKey)).map(p => p.summary).join(' or ');
      for (let i = pickedSet.length; i < k; i++) {
        const name = title + (k - pickedSet.length > 1 ? ' #' + (i - pickedSet.length + 1) : '') + ': ' + what;
        altSlots.push({ code: 'CHOOSE: ' + name, units, groupKey: rest[0].key, title: name, pathChoiceKey: key });
      }
    }
    // ethics/writing last so overlap info (a required course that is also on the writing list) is known
    for (const { s, sec } of bySection.filter(b => !EW.test(b.s.title)).concat(bySection.filter(b => EW.test(b.s.title)))) {
      sec.forEach(choose);
      if (s.needSubgroups) { if (sec.length > s.needSubgroups) resolve(sec, s.needSubgroups, s.title); continue; }
      // same-name groups, and groups the audit printed "OR)" before, are alternatives (pick 1)
      const id = sec.map((x, i) => i);
      sec.forEach((x, i) => { id[i] = x._orPrev && i ? id[i - 1] : id[sec.findIndex(y => y.name === x.name)]; });
      for (const r of new Set(id)) { const set = sec.filter((x, i) => id[i] === r); if (set.length > 1) resolve(set, 1, s.title); }
    }
    for (const gr of groups) if (gr._parent) gr.selected = gr._parent.selected;
    for (const gr of groups) if (gr.choice && gr.selected && gr._open) gr.undecided = true;

    // nodes: taken + chosen + transitive prereqs
    const nodes = new Map();
    const add = (code, extra) => {
      if (nodes.has(code)) return;
      const c = COURSES[code], t = taken[code];
      nodes.set(code, Object.assign({ code, title: c ? c.t : t ? t.title : code, units: c ? c.u : t ? t.units : 4, offered: c ? c.off : '?', prereqs: c ? c.pre : [] }, c && c.req && !c.pre.length ? { req: c.req } : {}, extra));
    };
    const viaSrc = new Set(Object.entries(taken).filter(([c, t]) => t.via && COURSES[c]).map(([, t]) => t.via)); // a source stays a node unless a real course stands in for it
    const countsFor = c => bySection.flatMap(({ s, sec }) => sec.filter(g => (g.taken || []).includes(c) && !/^COURSE COUNT CHECK/.test(s.title) && (g._slots || []).length > (g.need || 0)).map(g => ({ key: g.key, name: g.name })));
    for (const [code, t] of Object.entries(taken)) if (!t.subst && !viaSrc.has(code) && !(t.via && !COURSES[code])) add(code, { status: st(t), term: t.term, ...(st(t) === 'ip' && { countsFor: countsFor(code) }), ...(later(code) && { enrolled: true }), ...(t.movedFrom && { movedFrom: t.movedFrom }) });
    for (const gr of groups) if (gr.selected) for (const c of gr.chosen) {
      if (c.code.startsWith('GE: ')) add(c.code, { title: gr.name, units: gr._slotUnits, offered: 'FWS', status: 'placeholder', groupKey: gr.key });
      else add(c.code, { groupKey: pickedBy.get(c.code) || chosenBy.get(c.code) || gr.key });
    }
    // pending decisions hold their units in the plan; scheduled like GE slots
    const slot = (code, title, units, groupKey, extra) => { let c = code, i = 2; while (nodes.has(c)) c = code + ' (' + i++ + ')'; add(c, Object.assign({ title, units, offered: 'FWS', status: 'placeholder', groupKey, prereqs: [] }, extra)); };
    for (const gr of groups) if (gr.undecided && gr.selected) for (let i = 1; i <= gr._open; i++) slot('CHOOSE: ' + gr.name + (gr._open > 1 ? ' #' + i : ''), gr.name, gr._slotUnits, gr.key);
    for (const a of altSlots) slot(a.code, a.title, a.units, a.groupKey, { pathChoiceKey: a.pathChoiceKey });
    const pull = stack => { while (stack.length) for (const grp of nodes.get(stack.pop()).prereqs) {
      if (grp.some(x => taken[x])) continue; // met by a course the audit substituted (no node of its own)
      const m = grp.find(x => nodes.has(x)) || grp[0];
      if (!nodes.has(m)) { add(m, {}); stack.push(m); }
    } };
    pull([...nodes.keys()].filter(c => !taken[c]));
    // undecided path choice: one PATH node; its prereqs = prereqs of every path's courses from outside the path.
    // Prereqs only an undecided path needs are added but not planned. Decided: no PATH node; the taken paths' courses
    // and slots are ordinary nodes tagged fromPath.
    const open = pc => pc.chosenPaths.length < pc.pick;
    for (const pc of pathChoices) if (!open(pc)) for (const n of nodes.values())
      if (n.groupKey && !n.pathChoiceKey && pc.chosenPaths.some(k => n.groupKey === k || n.groupKey.startsWith(k + '|'))) n.fromPath = pc.key;
    // a course the user picked in a pick-N-of-M group (or a taken list path): the UI offers "change pick" on it
    for (const n of nodes.values()) { const g = groups.find(x => x.key === pickedBy.get(n.code)); if (g && g.choice && g.selected) n.pickedFor = g.key; }
    const before = new Set(nodes.keys());
    for (const pc of pathChoices.filter(open)) {
      const pre = new Map();
      for (const p of pc.paths) for (const c of p.courses) for (const grp of (COURSES[c] || { pre: [] }).pre)
        if (!grp.some(x => p.courses.includes(x))) pre.set(grp.join('|'), grp);
      add('PATH: ' + pc.key, { title: pc.title, units: Math.min(...pc.paths.map(p => p.units)), offered: '', status: 'path', pathChoiceKey: pc.key, prereqs: [...pre.values()] });
    }
    pull(pathChoices.filter(open).map(pc => 'PATH: ' + pc.key));
    for (const n of nodes.values()) if (!before.has(n.code) && n.status !== 'path') n.pathPrereq = true;
    for (const n of nodes.values()) if (!n.status) n.status = n.prereqs.every(grp => grp.some(x => taken[x] && !later(x))) ? 'ready' : 'locked';
    const edges = [];
    for (const n of nodes.values()) for (const grp of n.prereqs) for (const p of grp) if (nodes.has(p)) edges.push({ from: p, to: n.code });
    // each path's courses in prerequisite order: pre = prereqs present as nodes, after = courses of the same path
    for (const pc of pathChoices) for (const p of pc.paths) {
      const seen = new Set(), visit = c => {
        if (seen.has(c)) return; seen.add(c);
        const ps = (COURSES[c] || { pre: [] }).pre.flat(), after = ps.filter(x => x !== c && p.courses.includes(x));
        after.forEach(visit);
        p.chain.push({ code: c, pre: [...new Set(ps.filter(x => !p.courses.includes(x) && nodes.has(x)))], after });
      };
      p.chain = []; p.courses.forEach(visit);
    }

    // plan
    const todo = [...nodes.values()].filter(n => !taken[n.code] && n.status !== 'path' && !n.pathPrereq);
    let real = todo.filter(n => n.status !== 'placeholder');
    const slots = todo.filter(n => n.status === 'placeholder');
    for (const n of real) if (n.offered === '') warnings.push(`${n.code} can't be scheduled: ${COURSES[n.code].offNote || 'not offered'}.`);
    for (let changed = true; changed;) { // drop courses that can never be scheduled, and whatever depends on them
      changed = false;
      const keep = real.filter(n => n.offered !== '' && n.prereqs.every(grp => grp.some(x => taken[x] || real.some(r => r.code === x))));
      if (keep.length < real.length) { real.filter(n => !keep.includes(n) && n.offered !== '').forEach(n => warnings.push(`${n.code} can't be scheduled because a prerequisite is never offered.`)); real = keep; changed = true; }
    }
    // priority: longest chain of later courses, then most direct dependents, then units. Sorted once: every quarter takes
    // the first `per` eligible courses in this order, so the scheduler can be re-run cheaply under other constraints.
    const kids = new Map(real.map(n => [n.code, []]));
    for (const n of real) for (const grp of n.prereqs) for (const x of new Set(grp)) if (kids.has(x) && x !== n.code) kids.get(x).push(n.code);
    const hMemo = new Map(), height = c => hMemo.get(c) ?? (hMemo.set(c, 1), hMemo.set(c, 1 + Math.max(0, ...kids.get(c).map(height))), hMemo.get(c));
    const order = real.slice().sort((a, b) => height(b.code) - height(a.code) || kids.get(b.code).length - kids.get(a.code).length || b.units - a.units);
    // expected graduation: the user's own term (opts.expected) when it is a real term, else the audit's
    const expTerm = opts.expected && DARS.termIndex(opts.expected) != null ? opts.expected : parsed.student.expected;
    // planning starts the quarter after the current one. Classes enrolled for a later quarter take seats there and only count as
    // prereqs after it; in-progress classes of a finished quarter (grade pending) count as done.
    const exp = DARS.termIndex(expTerm), NONE = new Set();
    const ahead = Object.entries(taken).filter(([, x]) => st(x) === 'ip' && !x.subst && DARS.termIndex(x.term) > t0).map(([c, x]) => [c, DARS.termIndex(x.term)]);
    const have0 = Object.keys(taken).filter(c => !ahead.some(a => a[0] === c));
    const nowIp = new Set(Object.entries(taken).filter(([, x]) => st(x) === 'ip' && x.term === nowTerm).map(([c]) => c));
    const usable = qOk;
    // notBefore: code -> earliest term index (defers, what-if slips); ban: code -> term indexes it may not use (conflicts);
    // pins: code -> term index the user moved it to. A pinned course waits for that term and takes a seat first there (even past
    // perQuarter) when it is offered, not banned and its prereqs are met; otherwise it is scheduled normally after it.
    function schedule(notBefore, ban, pins = PINS) {
      // the current quarter takes only classes you moved into it (pins); classes in progress in it are not prereqs for those
      const at = new Map(), plan = [], have = new Set(have0.filter(c => !nowIp.has(c)));
      let left = order, sl = slots.slice(), t = t0 - 1, quarters = 0;
      while ((left.length || sl.length) && quarters < 16) {
        const forcedHere = [...pins].some(([c, u]) => u === t + 1 && FORCE.has(c));
        if (!usable(++t) && !forcedHere) continue;
        if (t > t0) { quarters++; nowIp.forEach(c => have.add(c)); }
        const seats = t === t0 || !usable(t) ? 0 : per - ahead.filter(a => a[1] === t).length;
        for (const [c, at] of ahead) if (at < t) have.add(c);
        const ok = n => FORCE.has(n.code) && pins.get(n.code) === t || offeredAt(n.code, n.offered, t) && !(ban.get(n.code) || NONE).has(t) && n.prereqs.every(grp => grp.some(x => have.has(x)));
        const picks = left.concat(sl).filter(n => pins.get(n.code) === t && ok(n)), free = n => !picks.includes(n) && !(pins.get(n.code) > t);
        for (const n of left) {
          if (picks.length >= seats) break;
          if (free(n) && !(notBefore.get(n.code) > t) && ok(n)) picks.push(n);
        }
        picks.push(...sl.filter(free).slice(0, Math.max(0, seats - picks.length)));
        if (!picks.length) continue;
        left = left.filter(n => !picks.includes(n)); sl = sl.filter(n => !picks.includes(n));
        picks.forEach(n => { at.set(n.code, t); have.add(n.code); });
        plan.push({ t, picks });
      }
      return { at, plan, left: left.concat(sl), final: plan.length ? plan[plan.length - 1].t : null };
    }
    const past = run => [...run.at].filter(([, t]) => t > exp).map(([c]) => c);
    const tn = t => t == null ? 'nowhere' : DARS.termName(t);
    // quarters between two terms, not counting summers when summer is off
    const ord = t => opts.useSummer ? t : t - Math.floor((t + 1) / 4);
    const nextOff = (n, t) => { for (let u = t + 1; u <= t + 8; u++) if (usable(u) && offeredAt(n.code, n.offered, u)) return u; return null; };

    // defers: not before that term (still only in offered quarters)
    const realSet = new Set(real.map(n => n.code)), notBefore = new Map();
    for (const [c, term] of Object.entries(opts.defers || {})) {
      const ti = DARS.termIndex(term);
      if (!realSet.has(c)) warnings.push(`Ignored your deferral of ${c}: it is not a course in the plan.`);
      else if (ti == null) warnings.push(`Ignored your deferral of ${c}: "${term}" is not a term.`);
      else notBefore.set(c, ti);
    }
    // pins (moves): that term, if it is after the current term, usable and the course is offered then; a pin beats a defer
    const PINS = new Map(), todoSet = new Set(real.concat(slots).map(n => n.code));
    for (const [c, term] of Object.entries(opts.pins || {})) {
      const ti = DARS.termIndex(term), n = nodes.get(c);
      if (movedEnrolled.has(c) || taken[c] && st(taken[c]) === 'ip') continue; // handled above
      if (!todoSet.has(c)) warnings.push(`Ignored your move of ${c}: it is not in the plan.`);
      else if (FORCE.has(c) && ti != null && ti >= t0) { PINS.set(c, ti); notBefore.delete(c); }
      else if (ti == null || ti < t0 || !usable(ti)) warnings.push(`Ignored your move of ${c} to ${term}: not a quarter the plan uses.`);
      else if (!offeredAt(n.code, n.offered, ti)) warnings.push(`Ignored your move of ${c} to ${term}: it is not offered in ${{ F: 'Fall', W: 'Winter', S: 'Spring', U: 'Summer' }[qOf(ti)]}${n.offered.includes(qOf(ti)) ? ` ${term.slice(2)} (not in the Schedule of Classes for that term)` : ''}.`);
      else { PINS.set(c, ti); notBefore.delete(c); }
    }
    // conflicts: a and b can't share `term`. Plan it both ways and keep the course whose move hurts less:
    // unscheduled courses, then final term, then courses past expected graduation, then other courses moved, then total shift.
    let ban = new Map(), cur = schedule(notBefore, ban);
    const conflictResolutions = [];
    const unlocks = c => { const seen = new Set(), go = x => kids.get(x).forEach(k => { if (!seen.has(k)) { seen.add(k); go(k); } }); go(c); return seen.size; };
    for (const cf of opts.conflicts || []) {
      const { a, b, term } = cf || {}, T = DARS.termIndex(term);
      if (!realSet.has(a) || !realSet.has(b) || a === b || T == null) {
        warnings.push(`Ignored your conflict between ${a || '?'} and ${b || '?'}${term ? ' in ' + term : ''}: ${a === b ? 'it names one course twice' : T == null ? 'no valid term' : 'both must be courses in the plan'}.`);
        continue;
      }
      if (cur.at.get(a) !== T || cur.at.get(b) !== T) {
        conflictResolutions.push({ a, b, term, kept: null, moved: null, movedTo: null, filledBy: null, why: `No clash now: ${a} is planned for ${tn(cur.at.get(a))} and ${b} for ${tn(cur.at.get(b))}.` });
        continue;
      }
      const bump = c => {
        const bn = new Map(ban); bn.set(c, new Set(ban.get(c)).add(T));
        const run = schedule(notBefore, bn), pb = new Set(past(cur));
        let changed = 0, shift = 0;
        for (const [x, t] of cur.at) { const u = run.at.get(x); if (u !== t && x !== a && x !== b) changed++; shift += u == null ? 16 : Math.abs(ord(u) - ord(t)); }
        return { ban: bn, run, score: [run.left.length, run.final, past(run).filter(x => !pb.has(x)).length, changed, shift], changed };
      };
      const A = bump(a), B = bump(b), cmp = A.score.findIndex((v, i) => v !== B.score[i]);
      const keepA = cmp < 0 || B.score[cmp] < A.score[cmp]; // a tie keeps the first-named course
      const [kept, moved, win, lose] = keepA ? [a, b, B, A] : [b, a, A, B];
      const cost = r => r.run.left.length ? `leaves ${r.run.left.map(n => n.code).join(', ')} unscheduled`
        : r.run.final > cur.final ? `delays your last quarter to ${tn(r.run.final)}`
          : r.score[2] ? `puts ${plural(r.score[2], 'course')} past expected graduation`
            : r.changed ? `moves ${plural(r.changed, 'other course')}` : 'changes nothing else';
      const u = unlocks(kept);
      const why = cmp < 0 ? `Kept ${kept}: moving either course ${cost(win)}, so the first-named one stays; ${moved} moves to ${tn(win.run.at.get(moved))}.`
        : `Kept ${kept}: ${u ? `it unlocks ${plural(u, 'later course')}` : `moving it ${cost(lose)}`}; moving ${moved} instead ${cost(win)}.`;
      const prev = cur;
      ban = win.ban; cur = win.run;
      const into = (cur.plan.find(p => p.t === T) || { picks: [] }).picks.map(n => n.code).find(c => c !== kept && prev.at.get(c) !== T);
      conflictResolutions.push({ a, b, term, kept, moved, movedTo: cur.at.has(moved) ? tn(cur.at.get(moved)) : null, filledBy: into || null, why });
    }
    // critical: slipping it one offered quarter pushes the last quarter past expected graduation, puts a course past expected graduation
    // that wasn't, or leaves something unscheduled. slack = offered quarters it can slip without that (max 4).
    // ponytail: one scheduler re-run per slip (<= 5 per course); fine for a degree's ~40 courses.
    const pastBase = new Set(past(cur));
    // A later last quarter only counts when it lands after expected graduation (or no expected term is known);
    // finishing a quarter later but still on time is not a cascade.
    const lateEnd = run => run.final > cur.final && (Number.isNaN(exp) || run.final > exp);
    const hurts = run => run.left.length > cur.left.length || lateEnd(run) || past(run).some(c => !pastBase.has(c));
    for (const n of real) {
      if (!cur.at.has(n.code)) continue;
      let s = 0, t = cur.at.get(n.code), why = null;
      while (s < 4 && (t = nextOff(n, t)) != null) {
        const nb = new Map(notBefore), pw = new Map(PINS); nb.set(n.code, t); pw.delete(n.code);
        const run = schedule(nb, ban, pw);
        if (hurts(run)) {
          const np = past(run).filter(c => !pastBase.has(c)), gone = run.left.filter(x => !cur.left.includes(x)).map(x => x.code);
          why = lateEnd(run) ? `your last quarter to ${tn(run.final)}, past expected graduation` : np.length ? `${np.slice(0, 2).join(', ')}${np.length > 2 ? ' and more' : ''} past expected graduation` : `${gone.join(', ')} out of the plan`;
          break;
        }
        s++;
      }
      n.slack = s; n.critical = s === 0 && !!why;
      if (n.critical) n.criticalWhy = why;
    }
    for (const [c, t] of cur.at) nodes.get(c).planned = DARS.termName(t);
    for (const [c, t] of PINS) if (cur.at.get(c) !== t) warnings.push(`Couldn't move ${c} to ${tn(t)}: ${(ban.get(c) || NONE).has(t) ? 'a conflict you marked moves it out' : 'its prerequisites are not done before then'}.`);
    order.forEach((n, i) => { n.priority = i; n.unlocks = unlocks(n.code); });
    const plan = cur.plan.map(({ t, picks }) => ({ term: DARS.termName(t), courses: picks.map(n => n.code), units: picks.reduce((u, n) => u + n.units, 0), beyondExpected: t > exp,
      enrolled: ahead.filter(a => a[1] === t).map(a => a[0]) }));
    // parts of the degree the audit could not list, and unit totals the listed courses do not reach
    warnings.push(...(parsed.notices || []));
    const upper = n => numOf((DARS.splitCode(n.code) || {}).num) >= 100 ||
      n.status === 'placeholder' && (groups.find(x => x.key === n.groupKey) || { options: [] }).options.every(c => numOf((DARS.splitCode(c) || {}).num) >= 100) && !!n.groupKey;
    const udUnits = [...cur.at.keys()].map(c => nodes.get(c)).filter(upper).reduce((u, n) => u + n.units, 0);
    if (parsed.upperUnitsNeeded > udUnits) warnings.push(`The audit needs ${parsed.upperUnitsNeeded} more upper-division units (courses numbered 100 to 199). The courses and slots in this plan cover ${udUnits}; the other ${+(parsed.upperUnitsNeeded - udUnits).toFixed(1)} have to come from upper-division courses you select for the open slots, or from extra courses.`);
    if (cur.left.length) warnings.push(`Stopped planning after 16 quarters; still unscheduled: ${cur.left.map(n => n.code).join(', ')}.`);

    for (const gr of groups) for (const k of Object.keys(gr)) if (k[0] === '_') delete gr[k];
    const plannedUnits = plan.reduce((u, p) => u + p.units, 0);
    return {
      currentTerm: nowTerm, auditTerm: parsed.currentTerm, expectedTerm: expTerm, auditExpected: parsed.student.expected,
      // classes enrolled in the current term: shown as the plan's first column, not part of `plan`
      current: Object.entries(taken).filter(([, x]) => st(x) === 'ip' && !x.subst && x.term === nowTerm).map(([c]) => c), warnings, groups, pathChoices, conflictResolutions,
      nodes: [...nodes.values()], edges, plan,
      stats: { unitsEarned: Object.values(parsed.taken).filter(x => st(x) === 'done' && !x.via && !x.subst).reduce((u, x) => u + x.units, 0),
        unitsNeeded: parsed.unitsNeeded, plannedUnits, coursesRemaining: plan.reduce((n, p) => n + p.courses.length, 0) },
    };
  }
  // opts.drops[code]: a class the audit lists as in progress that you unselected (you mean to drop it and take something else).
  // It stops counting: each requirement it was counted for needs one more course (and its units), with the class back
  // among its options. A requirement the audit already counts as complete prints no option list, so there it is the only option.
  function unenroll(parsed, drops) {
    const ds = Object.keys(drops || {}).filter(c => parsed.taken[c] && (parsed.taken[c].status || (parsed.taken[c].grade === 'IP' ? 'ip' : 'done')) === 'ip');
    if (!ds.length) return parsed;
    const taken = Object.assign({}, parsed.taken), units = c => taken[c].units || 4;
    const sections = parsed.sections.map(sec => Object.assign({}, sec, { groups: sec.groups.map(gr => {
      const hit = ds.filter(c => (gr.taken || []).includes(c));
      if (!hit.length) return gr;
      const sp = c => { const k = DARS.splitCode(c) || { dept: c.slice(0, c.lastIndexOf(' ')), num: c.slice(c.lastIndexOf(' ') + 1) }; return { dept: k.dept, num: k.num, alts: [c] }; };
      const has = c => gr.options.some(o => (o.alts || []).includes(c));
      return Object.assign({}, gr, { taken: gr.taken.filter(c => !hit.includes(c)), needCourses: (gr.needCourses || 0) + hit.length,
        ...(gr.needUnits != null && { needUnits: gr.needUnits + hit.reduce((u, c) => u + units(c), 0) }),
        options: gr.options.concat(hit.filter(c => !has(c)).map(sp)) });
    }) }));
    ds.forEach(c => delete taken[c]);
    return Object.assign({}, parsed, { taken, sections });
  }
  // What-if for the UI: { before, after, diff, opts } where opts is `opts` with the change applied (hand it to build to keep it).
  // change: { type: 'defer', code } (to the next quarter it is offered after its planned one) | { type: 'conflict', a, b, term }
  //       | { type: 'undefer', code } | { type: 'unconflict', a, b, term } | { type: 'move', code, term } (pin it there)
  //       | { type: 'unmove', code } | { type: 'swapIn', code, out, term } (pin code to term, defer out past it).
  // Never throws on a course that is not planned.
  function previewChange(parsed, opts = {}, change = {}) {
    const before = build(parsed, opts), o = Object.assign({}, opts, { defers: Object.assign({}, opts.defers), pins: Object.assign({}, opts.pins), conflicts: (opts.conflicts || []).slice() });
    const same = (x, y) => x && y && x.term === y.term && [x.a, x.b].sort().join('|') === [y.a, y.b].sort().join('|');
    const node = c => before.nodes.find(x => x.code === c), n = node(change.code), subject = [change.code, change.a, change.b, change.out].filter(Boolean);
    // defer to the next quarter it is offered after `term`
    const deferPast = (x, term) => {
      const t = DARS.termIndex(term);
      delete o.pins[x.code];
      for (let u = t + 1; u <= t + 8; u++) {
        const q = 'FWSU'[u % 4];
        if ((opts.useSummer || q !== 'U') && offeredAt(x.code, x.offered, u)) { o.defers[x.code] = DARS.termName(u); break; }
      }
    };
    if (change.type === 'defer' && n && n.planned) deferPast(n, n.planned);
    else if (change.type === 'move' || change.type === 'swapIn') {
      o.pins[change.code] = change.term; delete o.defers[change.code];
      o.force = Object.assign({}, opts.force); if (change.force) o.force[change.code] = true; else delete o.force[change.code];
      const out = change.type === 'swapIn' && node(change.out); // a GE:/CHOOSE: slot makes room by itself
      if (out && !/^(GE|CHOOSE): /.test(out.code)) deferPast(out, change.term);
    } else if (change.type === 'drop') { o.drops = Object.assign({}, opts.drops, { [change.code]: true }); delete o.pins[change.code]; }
    else if (change.type === 'undrop') { o.drops = Object.assign({}, opts.drops); delete o.drops[change.code]; }
    else if (change.type === 'unmove') { delete o.pins[change.code]; o.force = Object.assign({}, opts.force); delete o.force[change.code]; }
    else if (change.type === 'undefer') delete o.defers[change.code];
    else if (change.type === 'conflict' && !o.conflicts.some(x => same(x, change))) o.conflicts.push({ a: change.a, b: change.b, term: change.term });
    else if (change.type === 'unconflict') o.conflicts = o.conflicts.filter(x => !same(x, change));
    const after = build(parsed, o);
    const at = m => new Map(m.plan.flatMap(p => p.courses.map(c => [c, p.term])));
    const late = m => new Set(m.plan.filter(p => p.beyondExpected).flatMap(p => p.courses));
    const last = m => m.plan.length ? m.plan[m.plan.length - 1].term : null;
    const A = at(before), B = at(after), lb = late(before);
    const moved = [...A].filter(([c, t]) => B.has(c) && B.get(c) !== t).map(([code, from]) => ({ code, from, to: B.get(code) }));
    const base = c => c.replace(/ #\d+$/, ''), bBase = new Set([...B.keys()].map(base)); // "CHOOSE: X" becoming "CHOOSE: X #1" + "#2" is no loss
    const unschedulable = [...A.keys()].filter(c => !B.has(c) && !(/^(GE|CHOOSE): /.test(c) && bBase.has(base(c)))), pastExpected = [...late(after)].filter(c => !lb.has(c));
    const finalTermBefore = last(before), finalTermAfter = last(after), others = moved.filter(x => !subject.includes(x.code) && !/^(GE|CHOOSE): /.test(x.code)).length; // slots are not courses
    const later = finalTermBefore && finalTermAfter && DARS.termIndex(finalTermAfter) > DARS.termIndex(finalTermBefore);
    const severity = later || pastExpected.length || unschedulable.length || others >= 3 ? 'major' : others ? 'minor' : 'none';
    return { before, after, opts: o, diff: { finalTermBefore, finalTermAfter, pastExpected, moved, unschedulable, severity } };
  }
  // "What to take next" (pure, on a built model): `term`'s planned courses (default: the first planned quarter), most important
  // first, each with up to 3 alternates, best first. Importance: must take now (critical), then least slack, then most later
  // courses unlocked, then scheduler priority; GE:/CHOOSE: slots last. Alternates: other options of the same requirement
  // (a course selected in a select-N-of-M group, or a CHOOSE slot's group), then later-planned courses that could move up (in
  // scheduler order), options of open select-N-of-M groups and later GE slots, at most one per requirement per class, preferring
  // ones not already listed under a more important class. A course qualifies when it is offered
  // that quarter, every prereq group has a course done, in progress or planned earlier, it is not deferred past that term
  // (opts.defers) and a conflict did not move it out of that term.
  function nextQuarter(model, term, opts = {}) {
    const terms = model.plan.map(p => p.term), T = terms.includes(term) ? term : terms[0];
    if (!T) return { term: null, terms, picks: [] };
    const ti = DARS.termIndex(T), q = 'FWSU'[((ti % 4) + 4) % 4], defers = opts.defers || {};
    const nm = new Map(model.nodes.map(n => [n.code, n])), at = n => n.planned ? DARS.termIndex(n.planned) : null;
    // what is finished before this quarter starts: done, in progress in an earlier quarter, or planned earlier. A class you are
    // enrolled in for this very quarter (or a later one) is not a met prerequisite yet.
    const have = new Set(model.nodes.filter(n => n.status === 'done' || n.status === 'ip' && !(DARS.termIndex(n.term) >= ti) || at(n) < ti && at(n) != null).map(n => n.code));
    const moved = new Set((model.conflictResolutions || []).filter(r => r.term === T && r.moved).map(r => r.moved));
    const can = c => {
      const k = COURSES[c], n = nm.get(c), off = k ? k.off : n ? n.offered : '';
      return !have.has(c) && !(n && n.planned === T) && offeredAt(c, off, ti) && !moved.has(c) &&
        !(defers[c] && DARS.termIndex(defers[c]) > ti) && (k ? k.pre : n ? n.prereqs : []).every(grp => grp.some(x => have.has(x)));
    };
    const titleOf = c => (nm.get(c) || {}).title || (COURSES[c] || {}).t || c;
    const groupOf = k => model.groups.find(g => g.key === k);
    // options of one requirement: highest A percentage first, courses with no grade data after, otherwise in the order given
    // ... and, in the term seat counts are known for, courses with an open section before waitlist-only before full
    const aOf = c => (gradeFor(c, T) || { a: -1 }).a, shut = c => ['waitlist', 'full'].indexOf(seatsFor(c, T)) + 1;
    const byA = list => list.slice().sort((x, y) => shut(x.code || x) - shut(y.code || y) || aOf(y.code || y) - aOf(x.code || x));
    const gr = x => Object.assign(x, { grade: gradeFor(x.code, T), seats: seatsFor(x.code, T) });
    const isSlot = c => /^(GE|CHOOSE): /.test(c);
    const real = (model.plan.find(p => p.term === T).courses).map(c => nm.get(c));
    const ranked = real.filter(n => !isSlot(n.code)).sort((a, b) => !!b.critical - !!a.critical || a.slack - b.slack || b.unlocks - a.unlocks || a.priority - b.priority)
      .concat(real.filter(n => isSlot(n.code)));
    const unl = n => n.unlocks ? `unlocks ${plural(n.unlocks, 'later course')}` : '';
    // pool for "if you can't take it", best first: later courses that can move up, options of open select-N-of-M groups, later GE slots
    const open = c => can(c) && seatsFor(c, T) !== 'full'; // a full class is no fallback
    const pool = model.nodes.filter(n => at(n) > ti && !isSlot(n.code) && open(n.code)).sort((a, b) => a.priority - b.priority)
      .map(b => ({ code: b.code, title: b.title, why: ['planned for ' + b.planned, unl(b)].filter(Boolean).join('; '), groupKey: null, same: false }))
      .concat(model.groups.filter(g => g.choice && g.undecided && g.selected !== false).flatMap(g => byA(g.alternatives.filter(a => open(a.code)))
        .map(a => ({ code: a.code, title: titleOf(a.code), why: 'option for ' + g.name.toLowerCase(), groupKey: g.key, same: false }))))
      .concat(model.nodes.filter(n => at(n) > ti && n.code.startsWith('GE: '))
        .map(n => ({ code: n.code, title: n.title, why: 'any approved course; moves up the slot planned for ' + n.planned, groupKey: null, same: false }))).map(gr);
    const used = new Map(), recd = new Set();
    const picks = ranked.map(n => {
      const slot = isSlot(n.code), g = groupOf(slot ? !n.pathChoiceKey && n.code.startsWith('CHOOSE: ') && n.groupKey : n.pickedFor);
      const alts = byA((g && g.choice ? g.alternatives : []).filter(a => open(a.code))).slice(0, 3)
        .map(a => gr({ code: a.code, title: titleOf(a.code), why: 'same requirement: ' + g.name.toLowerCase(), groupKey: g.key, same: true }));
      // one pool entry per requirement per column, so a long elective list doesn't fill it
      if (!slot) for (const b of pool.slice().sort((x, y) => (used.get(x.code) || 0) - (used.get(y.code) || 0))) {
        if (alts.length >= 3) break;
        if (alts.some(a => a.code === b.code || b.groupKey && a.groupKey === b.groupKey)) continue;
        used.set(b.code, (used.get(b.code) || 0) + 1);
        alts.push(b);
      }
      const rank = a => a.same ? -1 : pool.indexOf(a); // same requirement first, then pool order: best on top
      alts.sort((a, b) => rank(a) - rank(b) || shut(a.code) - shut(b.code) || aOf(b.code) - aOf(a.code));
      const st = seatsFor(n.code, T), shutWhy = st ? (st === 'full' ? 'full' : 'waitlist only') + ` as of ${GRADES.asOf}` : '';
      const why = slot ? (n.code.startsWith('GE: ') ? 'any approved course from the list' : 'decision pending: select a course')
        : [n.critical ? 'must take now: delaying it pushes back ' + n.criticalWhy : `can slip ${n.slack}${n.slack >= 4 ? '+' : ''} offered quarter${n.slack === 1 ? '' : 's'}`, unl(n), shutWhy].filter(Boolean).join('; ');
      // an open slot: every course on its requirement's list that can be taken this quarter
      const sg = slot && !n.pathChoiceKey && groupOf(n.groupKey);
      const options = sg ? byA((sg.placeholder ? sg.options : sg.alternatives.map(a => a.code)).filter(c => COURSES[c] && can(c))).map(c => gr({ code: c, title: titleOf(c), units: COURSES[c].u })) : [];
      // recommendation for an open slot: the option with the most A's that can be taken this quarter and that no earlier slot of
      // the quarter was given; none when that option has no grade data or no open section
      const top = options.find(o => !recd.has(o.code)), rec = top && top.grade && !top.seats ? Object.assign(top, { rec: true }) : null;
      if (rec) recd.add(rec.code);
      return gr({ code: n.code, title: n.title, units: n.units, critical: !!n.critical, slot, why, alts, options, groupKey: sg ? sg.key : null, rec: rec ? rec.code : null });
    });
    return { term: T, terms, picks };
  }
  // Recommended options for a requirement's open slots: each slot's recommendation in the quarter it is planned for.
  // ponytail: slots in different quarters can recommend the same course (it is listed once); rank across quarters if that matters.
  function recommend(model, groupKey, opts) {
    const terms = [...new Set(model.nodes.filter(n => n.groupKey === groupKey && n.planned && /^(GE|CHOOSE): /.test(n.code)).map(n => n.planned))];
    return [...new Set(terms.flatMap(t => nextQuarter(model, t, opts).picks.filter(x => x.groupKey === groupKey && x.rec).map(x => x.rec)))];
  }
  g.MODEL = { build, previewChange, nextQuarter, recommend, gradeFor, seatsFor, offeredAt, setGrades, GRADES };
})(typeof module !== 'undefined' ? module.exports : window);
