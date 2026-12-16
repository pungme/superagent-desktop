#!/usr/bin/env python3
"""Who holds the big strings in a V8 heap snapshot.

    python3 -I scripts/heap-retainers.py <file.heapsnapshot> [min_bytes] [prefix]

For every string of at least min_bytes (default 50000) that starts with prefix (default any), walk
retainers up (skipping arrays, system objects and plain property bags) to the first owner with a
useful name (a React component's FiberNode via memoizedState/memoizedProps, a closure, a Map, a
named object), and sum the bytes per retaining path. Used for the 2026-12-16 RAM investigation
(e2e/perf/memory-perf.spec.ts MEM_SNAPSHOT_DIR).
"""
import json
import sys
from collections import defaultdict

path = sys.argv[1]
MIN = int(sys.argv[2]) if len(sys.argv) > 2 else 50_000
PREFIX = sys.argv[3] if len(sys.argv) > 3 else ''

snap = json.load(open(path))
meta = snap['snapshot']['meta']
nf = meta['node_fields']
ef = meta['edge_fields']
ntypes = meta['node_types'][0]
etypes = meta['edge_types'][0]
N = len(nf)
E = len(ef)
nodes = snap['nodes']
edges = snap['edges']
strings = snap['strings']
iT, iN, iS, iE, iId = nf.index('type'), nf.index('name'), nf.index('self_size'), nf.index('edge_count'), nf.index('id')
eT, eN, eTo = ef.index('type'), ef.index('name_or_index'), ef.index('to_node')

count = len(nodes) // N
# Reverse edges: node index -> list of (from node index, edge label)
first_edge = [0] * count
acc = 0
for i in range(count):
    first_edge[i] = acc
    acc += nodes[i * N + iE]

targets = set()
for i in range(count):
    t = ntypes[nodes[i * N + iT]]
    if t == 'string' and nodes[i * N + iS] >= MIN:
        s = strings[nodes[i * N + iN]]
        if s.startswith(PREFIX):
            targets.add(i)

rev = defaultdict(list)
for i in range(count):
    e0 = first_edge[i]
    for k in range(nodes[i * N + iE]):
        e = (e0 + k) * E
        to = edges[e + eTo] // N
        et = etypes[edges[e + eT]]
        if et == 'weak':
            continue
        name = edges[e + eN]
        label = strings[name] if et in ('context', 'property', 'internal', 'shortcut') else f'[{name}]'
        rev[to].append((i, label))


def node_name(i):
    t = ntypes[nodes[i * N + iT]]
    return t, strings[nodes[i * N + iN]]


BORING = {'Array', 'Object', '(object elements)', '(object properties)', 'system / Context', ''}


def owner_path(i, depth=12):
    path = []
    cur = i
    seen = {i}
    for _ in range(depth):
        refs = [r for r in rev.get(cur, []) if r[0] not in seen]
        if not refs:
            break
        # Prefer a non-system retainer.
        refs.sort(key=lambda r: (node_name(r[0])[0] in ('hidden', 'synthetic'), node_name(r[0])[1] in BORING))
        frm, label = refs[0]
        seen.add(frm)
        t, n = node_name(frm)
        path.append(f'{n or t}.{label}')
        cur = frm
        if n in ('FiberNode',) or t == 'closure' or n in ('Map', 'Set', 'Window', 'Window / ') or n.startswith('system / NativeContext'):
            if len(path) >= 3:
                break
    return ' <- '.join(path[:8])


by = defaultdict(lambda: [0, 0])
distinct = {}
for i in targets:
    st = strings[nodes[i * N + iN]]
    # V8 cuts string names at 1024 chars: the size is what tells pictures apart.
    k = (nodes[i * N + iS], st[:1024])
    distinct[k] = distinct.get(k, 0) + 1
for i in targets:
    import re as _re
    p = _re.sub(r'\[\d+\]|\.\d+ ', '[n] ', owner_path(i))
    by[p][0] += 1
    by[p][1] += nodes[i * N + iS]

total = sum(v[1] for v in by.values())
dup = sum(n - 1 for n in distinct.values())
print(f'distinct (by size) {len(distinct)}, possible copies {dup}')
print(f'{len(targets)} strings >= {MIN} bytes starting {PREFIX!r}: {total / 1048576:.1f} MB')
for p, (n, b) in sorted(by.items(), key=lambda kv: -kv[1][1])[:25]:
    print(f'{b / 1048576:7.1f} MB  {n:4d}  {p}')
