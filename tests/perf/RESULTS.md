# Perf results

Machine-readable runs live in `results/`; this file summarises them. Reproduce a run with `npm run perf -- --name <run>`
(see `README.md`). All times are milliseconds per operation measured inside the PocketBase JSVM unless marked HTTP.

## baseline-0.1.0 (before the D1 fix)

- Run: `npm run perf -- --name baseline-0.1.0` (default options; recorded in resumable chunks with `--resume`), created 2026-12-09T10:50Z.
- Tree: `ee95d33` with the uncommitted harness; variants `0.1.0` (`git:ee95d33`), `worktree` (same pb-query source as 0.1.0 at
  this point, so it doubles as an A/A noise check), `vanilla-native`, `vanilla-plain`.
- Environment: PocketBase 0.40.6, SQLite 3.53.4, Node v24.22.1, esbuild 0.28.2, darwin 25.5.0 arm64, Apple M5 (10 cores).
  Bundles: esbuild cjs/es2015/neutral; pb-query variants about 65 KB (the 0.1.0 bundle is larger only because its source path
  comments are longer), vanilla 17 KB, runtime 9.6 KB.
- Protocol: 5 paired trials per scale, 200 warm samples per trial of about 10 ms each (Date.now() resolution 1 ms), 200 ms warm-up,
  50 uninstrumented HTTP requests per cell and trial, concurrency 1. Small: 1,000 items / 100 owners / 5,000 events / 1,000 tokens;
  large: 20,000 / 2,000 / 100,000 / 20,000.
- Statement counts and plans are equal between pb-query and vanilla for every supported fixture (checked by the spec);
  the PK lookup runs exactly 1 statement in every variant.
- Unsupported in 0.1.0: `record-save` (saving an already loaded model needs a new API). Differing in 0.1.0: `nullable`,
  `left-join`, `aggregate` (nullable cells come back as native Go values instead of JS primitives; timed, never compared as equal).
- Allocation/memory: not measured; the JSVM exposes no heap or allocation counters to hooks. `counters` in the JSON carry
  per-fixture `DynamicModel`/`arrayOf`/`null*` constructions and JSVM-to-Go boundary calls instead.

### small scale ({"items":1000,"owners":100,"eventsPerItem":5,"tokens":1000})

| fixture | stmts | 0.1.0 p50 / p95 | worktree p50 / p95 | vanilla-native p50 / p95 | vanilla-plain p50 / p95 | 0.1.0 over plain p50 | worktree over plain p50 | 0.1.0 HTTP p50 | vanilla-plain HTTP p50 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| noop | 0 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 | 0.000 | 0.199 | 0.186 |
| pk | 1 | 0.125 / 0.140 | 0.131 / 0.145 | 0.019 / 0.019 | 0.021 / 0.021 | 0.103 | 0.110 | 0.311 | 0.199 |
| pk-vary | 1 | 0.132 / 0.139 | 0.132 / 0.138 | 0.019 / 0.021 | 0.021 / 0.024 | 0.110 | 0.110 | 0.287 | 0.173 |
| shape-vary | 1 | 0.125 / 0.138 | 0.125 / 0.138 | 0.018 / 0.019 | 0.019 / 0.021 | 0.105 | 0.105 | 0.275 | 0.162 |
| in-1 | 1 | 0.139 / 0.153 | 0.139 / 0.153 | 0.019 / 0.021 | 0.021 / 0.023 | 0.117 | 0.117 | 0.279 | 0.159 |
| in-2 | 1 | 0.147 / 0.162 | 0.141 / 0.153 | 0.025 / 0.025 | 0.027 / 0.030 | 0.120 | 0.113 | 0.290 | 0.164 |
| in-20 | 1 | 0.222 / 0.250 | 0.217 / 0.239 | 0.063 / 0.069 | 0.086 / 0.103 | 0.137 | 0.132 | 0.363 | 0.225 |
| in-100 | 1 | 0.563 / 0.579 | 0.556 / 0.611 | 0.217 / 0.239 | 0.333 / 0.375 | 0.229 | 0.222 | 0.683 | 0.481 |
| rows-1-narrow | 1 | 0.156 / 0.172 | 0.156 / 0.172 | 0.019 / 0.021 | 0.021 / 0.024 | 0.135 | 0.135 | 0.294 | 0.163 |
| rows-10-narrow | 1 | 0.170 / 0.186 | 0.172 / 0.188 | 0.023 / 0.026 | 0.033 / 0.036 | 0.136 | 0.139 | 0.310 | 0.169 |
| rows-100-narrow | 1 | 0.313 / 0.344 | 0.313 / 0.344 | 0.056 / 0.068 | 0.156 / 0.186 | 0.156 | 0.156 | 0.436 | 0.292 |
| rows-1-wide | 1 | 0.250 / 0.289 | 0.256 / 0.349 | 0.047 / 0.051 | 0.055 / 0.061 | 0.195 | 0.201 | 0.381 | 0.185 |
| rows-10-wide | 1 | 0.313 / 0.367 | 0.313 / 0.344 | 0.059 / 0.064 | 0.125 / 0.128 | 0.188 | 0.188 | 0.436 | 0.261 |
| rows-100-wide | 1 | 0.900 / 1.000 | 0.909 / 1.000 | 0.200 / 0.204 | 0.846 / 0.917 | 0.054 | 0.063 | 0.989 | 0.953 |
| nullable | 1 | 0.172 / 0.200 (differing) | 0.170 / 0.186 (differing) | 0.039 / 0.039 | 0.051 / 0.051 | 0.121 | 0.119 | 0.339 | 0.212 |
| left-join | 1 | 0.217 / 0.239 (differing) | 0.217 / 0.239 (differing) | 0.051 / 0.056 | 0.066 / 0.073 | 0.151 | 0.151 | 0.371 | 0.220 |
| aggregate | 1 | 0.200 / 0.220 (differing) | 0.217 / 0.220 (differing) | 0.029 / 0.032 | 0.035 / 0.041 | 0.165 | 0.182 | 0.361 | 0.187 |
| raw-condition | 1 | 0.278 / 0.306 | 0.289 / 0.324 | 0.109 / 0.111 | 0.125 / 0.138 | 0.153 | 0.165 | 0.451 | 0.286 |
| keyset | 1 | 0.250 / 0.275 | 0.250 / 0.275 | 0.066 / 0.066 | 0.084 / 0.093 | 0.166 | 0.166 | 0.414 | 0.244 |
| partial-index | 1 | 0.185 / 0.204 | 0.186 / 0.200 | 0.021 / 0.024 | 0.033 / 0.034 | 0.152 | 0.153 | 0.342 | 0.185 |
| insert | 1 | 0.116 / 0.128 | 0.111 / 0.130 | 0.055 / 0.064 | 0.055 / 0.066 | 0.062 | 0.057 | 0.328 | 0.246 |
| update | 1 | 0.075 / 0.086 | 0.077 / 0.086 | 0.023 / 0.026 | 0.023 / 0.026 | 0.051 | 0.053 | 0.261 | 0.185 |
| delete | 1 | 0.059 / 0.066 | 0.059 / 0.066 | 0.023 / 0.025 | 0.023 / 0.026 | 0.035 | 0.035 | 0.244 | 0.198 |
| bulk-insert-json | 1 | 0.625 / 0.733 | 0.667 / 0.733 | 0.196 / 0.239 | 0.200 / 0.222 | 0.425 | 0.467 | 0.751 | 0.350 |
| transaction | 2 | 0.186 / 0.209 | 0.188 / 0.219 | 0.078 / 0.086 | 0.078 / 0.086 | 0.108 | 0.109 | 0.375 | 0.261 |
| record-create | 2 | 0.132 / 0.150 | 0.132 / 0.150 | 0.063 / 0.075 | 0.070 / 0.078 | 0.061 | 0.061 | 0.307 | 0.231 |
| record-update | 2 | 0.078 / 0.094 | 0.078 / 0.094 | 0.059 / 0.066 | 0.063 / 0.075 | 0.016 | 0.016 | 0.240 | 0.209 |
| record-save | 1 | unsupported | unsupported | 0.031 / 0.037 | 0.036 / 0.043 | - | - | - | 0.209 |
| detail | 1 | 0.185 / 0.220 | 0.185 / 0.204 | 0.035 / 0.039 | 0.039 / 0.039 | 0.146 | 0.146 | 0.316 | 0.164 |
| views-2 | 2 | 0.333 / 0.367 | 0.333 / 0.367 | 0.055 / 0.060 | 0.059 / 0.070 | 0.275 | 0.275 | 0.432 | 0.188 |
| views-100 | 2 | 1.100 / 1.200 | 1.100 / 1.200 | 0.400 / 0.440 | 0.625 / 0.688 | 0.475 | 0.475 | 1.183 | 0.760 |
| verify | 2 | 0.263 / 0.275 | 0.263 / 0.316 | 0.039 / 0.043 | 0.046 / 0.051 | 0.217 | 0.217 | 0.421 | 0.204 |
| asset-patch | 2 | 0.200 / 0.239 | 0.196 / 0.239 | 0.051 / 0.056 | 0.051 / 0.060 | 0.149 | 0.145 | 0.359 | 0.200 |
| claim | 2 | 0.217 / 0.250 | 0.217 / 0.240 | 0.051 / 0.056 | 0.051 / 0.056 | 0.166 | 0.166 | 0.358 | 0.195 |
| schema-declare | - | 2.000 / 2.200 | 2.000 / 2.200 | unsupported | unsupported | - | - | 2.099 | - |
| adapter-dbx | - | 0.008 / 0.008 | 0.008 / 0.009 | unsupported | unsupported | - | - | 0.161 | - |
| adapter-records | - | 0.003 / 0.003 | 0.003 / 0.003 | unsupported | unsupported | - | - | 0.142 | - |
| pk~chain | - | 0.055 / 0.060 | 0.057 / 0.060 | unsupported | unsupported | - | - | 0.192 | - |
| pk~compile | - | 0.078 / 0.078 | 0.078 / 0.086 | unsupported | unsupported | - | - | 0.199 | - |
| pk~prebuilt | - | 0.066 / 0.073 | 0.063 / 0.069 | unsupported | unsupported | - | - | 0.257 | - |
| rows-100-wide~chain | - | 0.113 / 0.120 | 0.116 / 0.140 | unsupported | unsupported | - | - | 0.234 | - |
| rows-100-wide~compile | - | 0.147 / 0.162 | 0.147 / 0.172 | unsupported | unsupported | - | - | 0.264 | - |
| rows-100-wide~prebuilt | - | 0.786 / 0.857 | 0.769 / 0.846 | unsupported | unsupported | - | - | 1.006 | - |
| views-100~chain | - | 0.370 / 0.407 | 0.370 / 0.407 | unsupported | unsupported | - | - | 0.506 | - |
| views-100~compile | - | 0.500 / 0.545 | 0.500 / 0.500 | unsupported | unsupported | - | - | 0.610 | - |
| views-100~prebuilt | - | 0.688 / 0.733 | 0.667 / 0.733 | unsupported | unsupported | - | - | 1.185 | - |
| insert~chain | - | 0.043 / 0.047 | 0.043 / 0.047 | unsupported | unsupported | - | - | 0.194 | - |
| insert~compile | - | 0.053 / 0.060 | 0.055 / 0.060 | unsupported | unsupported | - | - | 0.193 | - |
| insert~prebuilt | - | 0.056 / 0.063 | 0.055 / 0.063 | unsupported | unsupported | - | - | 0.241 | - |

Stage costs (ms/op, p50), variant 0.1.0:

| fixture | createDbx | chain | compile | prebuilt fetch | native execute | conversion | full | over vanilla-plain |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| pk | 0.008 | 0.047 | 0.024 | 0.066 | 0.019 | 0.002 | 0.125 | 0.103 |
| rows-100-wide | 0.008 | 0.105 | 0.035 | 0.786 | 0.200 | 0.646 | 0.900 | 0.054 |
| views-100 | 0.008 | 0.363 | 0.130 | 0.688 | 0.400 | 0.225 | 1.100 | 0.475 |
| insert | 0.008 | 0.035 | 0.010 | 0.056 | 0.055 | 0.000 | 0.116 | 0.062 |

Global: {"floorMs":0.0001,"schemaDeclareMs":2,"createDbxMs":0.0078,"createRecordsMs":0.0027}; worktree: {"floorMs":0.0001,"schemaDeclareMs":2,"createDbxMs":0.0078,"createRecordsMs":0.0027}

Trial-to-trial p50 spread (max-min)/p50 over ok cells: median 0.083, max 0.292

### large scale ({"items":20000,"owners":2000,"eventsPerItem":5,"tokens":20000})

| fixture | stmts | 0.1.0 p50 / p95 | worktree p50 / p95 | vanilla-native p50 / p95 | vanilla-plain p50 / p95 | 0.1.0 over plain p50 | worktree over plain p50 | 0.1.0 HTTP p50 | vanilla-plain HTTP p50 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| noop | 0 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 | 0.000 | 0.163 | 0.168 |
| pk | 1 | 0.125 / 0.138 | 0.125 / 0.132 | 0.019 / 0.019 | 0.021 / 0.021 | 0.103 | 0.103 | 0.287 | 0.169 |
| pk-vary | 1 | 0.132 / 0.138 | 0.128 / 0.132 | 0.019 / 0.021 | 0.021 / 0.023 | 0.111 | 0.107 | 0.281 | 0.162 |
| shape-vary | 1 | 0.125 / 0.138 | 0.125 / 0.138 | 0.019 / 0.019 | 0.019 / 0.021 | 0.105 | 0.105 | 0.263 | 0.152 |
| in-1 | 1 | 0.139 / 0.145 | 0.139 / 0.153 | 0.019 / 0.021 | 0.021 / 0.024 | 0.117 | 0.117 | 0.268 | 0.150 |
| in-2 | 1 | 0.141 / 0.156 | 0.141 / 0.156 | 0.025 / 0.028 | 0.029 / 0.029 | 0.111 | 0.111 | 0.274 | 0.153 |
| in-20 | 1 | 0.233 / 0.256 | 0.217 / 0.239 | 0.066 / 0.073 | 0.093 / 0.103 | 0.139 | 0.124 | 0.356 | 0.219 |
| in-100 | 1 | 0.563 / 0.625 | 0.563 / 0.625 | 0.239 / 0.261 | 0.370 / 0.370 | 0.192 | 0.192 | 0.711 | 0.502 |
| rows-1-narrow | 1 | 0.156 / 0.172 | 0.156 / 0.172 | 0.019 / 0.021 | 0.021 / 0.024 | 0.135 | 0.135 | 0.307 | 0.171 |
| rows-10-narrow | 1 | 0.170 / 0.186 | 0.170 / 0.186 | 0.023 / 0.026 | 0.035 / 0.035 | 0.134 | 0.134 | 0.312 | 0.178 |
| rows-100-narrow | 1 | 0.313 / 0.313 | 0.294 / 0.324 | 0.055 / 0.060 | 0.156 / 0.156 | 0.156 | 0.138 | 0.434 | 0.286 |
| rows-1-wide | 1 | 0.233 / 0.256 | 0.233 / 0.250 | 0.047 / 0.047 | 0.055 / 0.055 | 0.178 | 0.178 | 0.374 | 0.197 |
| rows-10-wide | 1 | 0.294 / 0.323 | 0.300 / 0.324 | 0.059 / 0.064 | 0.125 / 0.128 | 0.169 | 0.175 | 0.449 | 0.258 |
| rows-100-wide | 1 | 0.833 / 0.917 | 0.846 / 0.923 | 0.200 / 0.200 | 0.769 / 0.846 | 0.064 | 0.077 | 1.004 | 0.944 |
| nullable | 1 | 0.170 / 0.186 (differing) | 0.170 / 0.186 (differing) | 0.039 / 0.043 | 0.051 / 0.056 | 0.119 | 0.119 | 0.337 | 0.208 |
| left-join | 1 | 0.217 / 0.239 (differing) | 0.217 / 0.239 (differing) | 0.051 / 0.055 | 0.066 / 0.073 | 0.151 | 0.151 | 0.369 | 0.221 |
| aggregate | 1 | 0.200 / 0.220 (differing) | 0.200 / 0.220 (differing) | 0.031 / 0.032 | 0.039 / 0.039 | 0.161 | 0.161 | 0.362 | 0.192 |
| raw-condition | 1 | 0.278 / 0.306 | 0.278 / 0.306 | 0.109 / 0.109 | 0.125 / 0.138 | 0.153 | 0.153 | 0.438 | 0.281 |
| keyset | 1 | 0.917 / 1.000 | 0.917 / 1.000 | 0.714 / 0.786 | 0.714 / 0.857 | 0.202 | 0.202 | 1.145 | 0.951 |
| partial-index | 1 | 0.186 / 0.203 | 0.185 / 0.204 | 0.023 / 0.023 | 0.033 / 0.035 | 0.153 | 0.152 | 0.344 | 0.192 |
| insert | 1 | 0.093 / 0.109 | 0.101 / 0.111 | 0.039 / 0.044 | 0.039 / 0.044 | 0.055 | 0.062 | 0.322 | 0.237 |
| update | 1 | 0.077 / 0.116 | 0.081 / 0.111 | 0.030 / 0.041 | 0.030 / 0.037 | 0.047 | 0.051 | 0.252 | 0.194 |
| delete | 1 | 0.059 / 0.069 | 0.060 / 0.066 | 0.023 / 0.028 | 0.023 / 0.026 | 0.035 | 0.036 | 0.244 | 0.198 |
| bulk-insert-json | 1 | 0.625 / 0.733 | 0.625 / 0.714 | 0.200 / 0.240 | 0.200 / 0.233 | 0.425 | 0.425 | 0.766 | 0.365 |
| transaction | 2 | 0.185 / 0.382 | 0.186 / 0.400 | 0.109 / 0.162 | 0.103 / 0.149 | 0.083 | 0.083 | 0.367 | 0.255 |
| record-create | 2 | 0.109 / 0.120 | 0.109 / 0.121 | 0.039 / 0.043 | 0.047 / 0.047 | 0.061 | 0.061 | 0.280 | 0.211 |
| record-update | 2 | 0.078 / 0.094 | 0.078 / 0.094 | 0.059 / 0.064 | 0.063 / 0.070 | 0.016 | 0.016 | 0.239 | 0.213 |
| record-save | 1 | unsupported | unsupported | 0.031 / 0.037 | 0.039 / 0.043 | - | - | - | 0.216 |
| detail | 1 | 0.185 / 0.204 | 0.185 / 0.203 | 0.035 / 0.039 | 0.039 / 0.043 | 0.147 | 0.147 | 0.347 | 0.195 |
| views-2 | 2 | 0.313 / 0.344 | 0.320 / 0.360 | 0.055 / 0.060 | 0.061 / 0.064 | 0.252 | 0.259 | 0.470 | 0.217 |
| views-100 | 2 | 1.100 / 1.200 | 1.100 / 1.200 | 0.435 / 0.478 | 0.625 / 0.688 | 0.475 | 0.475 | 1.248 | 0.797 |
| verify | 2 | 0.250 / 0.275 | 0.250 / 0.275 | 0.043 / 0.043 | 0.047 / 0.047 | 0.203 | 0.203 | 0.415 | 0.203 |
| asset-patch | 2 | 0.196 / 0.283 | 0.196 / 0.283 | 0.055 / 0.080 | 0.054 / 0.076 | 0.141 | 0.141 | 0.366 | 0.209 |
| claim | 2 | 0.220 / 0.260 | 0.220 / 0.260 | 0.051 / 0.061 | 0.055 / 0.066 | 0.165 | 0.165 | 0.362 | 0.202 |
| schema-declare | - | 2.000 / 2.200 | 2.000 / 2.200 | unsupported | unsupported | - | - | 2.084 | - |
| adapter-dbx | - | 0.007 / 0.008 | 0.008 / 0.008 | unsupported | unsupported | - | - | 0.161 | - |
| adapter-records | - | 0.003 / 0.003 | 0.003 / 0.003 | unsupported | unsupported | - | - | 0.141 | - |
| pk~chain | - | 0.059 / 0.059 | 0.056 / 0.060 | unsupported | unsupported | - | - | 0.187 | - |
| pk~compile | - | 0.078 / 0.078 | 0.078 / 0.078 | unsupported | unsupported | - | - | 0.191 | - |
| pk~prebuilt | - | 0.066 / 0.073 | 0.063 / 0.069 | unsupported | unsupported | - | - | 0.241 | - |
| rows-100-wide~chain | - | 0.116 / 0.116 | 0.109 / 0.120 | unsupported | unsupported | - | - | 0.221 | - |
| rows-100-wide~compile | - | 0.139 / 0.153 | 0.139 / 0.153 | unsupported | unsupported | - | - | 0.249 | - |
| rows-100-wide~prebuilt | - | 0.733 / 0.800 | 0.769 / 0.800 | unsupported | unsupported | - | - | 0.980 | - |
| views-100~chain | - | 0.370 / 0.407 | 0.367 / 0.400 | unsupported | unsupported | - | - | 0.503 | - |
| views-100~compile | - | 0.455 / 0.500 | 0.455 / 0.500 | unsupported | unsupported | - | - | 0.601 | - |
| views-100~prebuilt | - | 0.667 / 0.733 | 0.667 / 0.733 | unsupported | unsupported | - | - | 1.187 | - |
| insert~chain | - | 0.043 / 0.047 | 0.043 / 0.047 | unsupported | unsupported | - | - | 0.195 | - |
| insert~compile | - | 0.055 / 0.060 | 0.055 / 0.060 | unsupported | unsupported | - | - | 0.195 | - |
| insert~prebuilt | - | 0.055 / 0.066 | 0.055 / 0.063 | unsupported | unsupported | - | - | 0.243 | - |

Stage costs (ms/op, p50), variant 0.1.0:

| fixture | createDbx | chain | compile | prebuilt fetch | native execute | conversion | full | over vanilla-plain |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| pk | 0.007 | 0.051 | 0.020 | 0.066 | 0.019 | 0.002 | 0.125 | 0.103 |
| rows-100-wide | 0.007 | 0.109 | 0.023 | 0.733 | 0.200 | 0.569 | 0.833 | 0.064 |
| views-100 | 0.007 | 0.363 | 0.084 | 0.667 | 0.435 | 0.190 | 1.100 | 0.475 |
| insert | 0.007 | 0.035 | 0.012 | 0.055 | 0.039 | 0.000 | 0.093 | 0.055 |

Global: {"floorMs":0.0001,"schemaDeclareMs":2,"createDbxMs":0.0075,"createRecordsMs":0.0027}; worktree: {"floorMs":0.0001,"schemaDeclareMs":2,"createDbxMs":0.0078,"createRecordsMs":0.0027}

Trial-to-trial p50 spread (max-min)/p50 over ok cells: median 0.060, max 0.535

### Cold (first request after a fresh small-scale start, median of 5)

| fixture | variant | HTTP ms | require ms | first op ms | evaluated on 1st / 2nd request |
|---|---|---:|---:|---:|---|
| pk | 0.1.0 | 8.683 | 7 | 0 | 5/5, 0/5 |
| pk | worktree | 8.470 | 7 | 0 | 5/5, 0/5 |
| pk | vanilla-native | 2.549 | 1 | 0 | 5/5, 0/5 |
| pk | vanilla-plain | 2.414 | 1 | 0 | 5/5, 0/5 |
| views-100 | 0.1.0 | 10.033 | 7 | 2 | 5/5, 0/5 |
| views-100 | worktree | 9.906 | 7 | 1 | 5/5, 0/5 |
| views-100 | vanilla-native | 3.328 | 1 | 1 | 5/5, 0/5 |
| views-100 | vanilla-plain | 3.269 | 1 | 1 | 5/5, 0/5 |

VM: {"distinctRuntimes":10,"requests":1640,"evaluatedRequests":40,"requireCacheScope":"per pooled JSVM runtime: a bundle is evaluated on the first require in each runtime and served from that runtime's require cache afterwards"}
Bundles: 0.1.0 66127 B, worktree 65272 B, vanilla-native 17370 B, vanilla-plain 17364 B, runtime 9635 B

### Re-measurement under the per-operation reset protocol

The runs behind this file's write cells were first recorded with a restore after each timed batch, so operations inside a batch
ran on accumulated state (and one write fixture, `delete`, restored its whole prepared range after the first operation). The
harness now restores after every operation (`hooks/runtime.ts`, resets in `hooks/shared.ts` scoped to the rows operation `i`
wrote, `delete` restoring only its own id) and subtracts the reset cost measured on the restored state; the real write cost stays in
the figure, equally for pb-query and vanilla. The write fixtures (every fixture that defines `reset`: `insert`, `update`, `delete`,
`bulk-insert-json`, `json-rows-insert`, `json-rows-update`, `transaction`, `record-create`, `record-update`, `record-save`,
`asset-patch`, `claim`, `insert~prebuilt`) were re-run with `npm run perf -- --into <file>`, which swaps the new cells into the
committed file and keeps its name, `createdAt` and environment, recomputes `overVanillaPlain` and `stages`, and records the run
under `reMeasured` in the JSON (5 paired trials of 200 samples, same protocol, every variant of the file together, 2026-12-10):

| file | re-measured with variants | scales | judgement redone |
|---|---|---|---|
| `baseline-0.1.0.json` | `0.1.0` (`git:ee95d33`), `worktree=git:ee95d33` (the baseline's worktree was the 0.1.0 source), vanilla | small, large | - |
| `post-d1.json` | `worktree=dir:.snapshots/post-d1`, vanilla | small, large | candidate spreads below |
| `candidates/perf1-wrap.json` | `post-d1`, `before=perf1-wrap-before`, `worktree=perf1-fetch-before` | small | adopted (see entry) |
| `candidates/perf1-fetch.json` | `post-d1`, `before=perf1-fetch-before`, `worktree=perf2-compile-before` | small | adopted |
| `candidates/perf2-patch.json` | `post-d1`, `before=perf2-patch-before`, `worktree=perf3-scan-before` | small | adopted |
| `candidates/perf4-path.json` | `post-d1`, `before=perf4-path-before`, `worktree=d10-builder-before` | small | adopted |
| `candidates/perf5-bind.json` | `post-d1`, `before=perf5-bind-before`, `worktree=perf5-bind-after` | small | adopted (unchanged; write cells within spread) |
| `final.json` | `0.1.0`, `worktree` (final tree), vanilla | small, large | tables regenerated |

A candidate's changed code is the next candidate's `before` snapshot (the snapshots differ exactly by the files each candidate
touched), so those snapshots stand in for the candidates' `worktree` variants. `perf5-bind`'s after state is the unit 05
worker-after git tree `8c3f8fb5988f49c4c91d2c94a5bf37bafa3c69d9`; `git archive` of its `packages/pb-query/src` is kept as
`.snapshots/perf5-bind-after` (gitignored) and differs from `.snapshots/perf5-bind-before` only in `dsl/field.ts`, so it is the
`worktree` variant of that re-measurement and `perf5-bind` was re-judged on the new write cells (entry below).

Not re-measured, with the reason: `perf2-compile`, `perf3-scan` and `d10-builder` were withdrawn on read fixtures and stage
cells whose figures do not involve a reset, and a write cell cannot turn a withdrawn candidate into an adopted one (gain is judged
on the targeted fixtures only). Their code was restored from the `before` snapshots and no snapshot of it exists, so their write
cells could not be re-measured. Instead those cells (the 11 write fixtures above, including `insert~prebuilt`, and the `insert`
stage entry derived from them) are absent from `candidates/perf2-compile.json`, `candidates/perf3-scan.json` and
`candidates/d10-builder.json`; each file lists them under `omittedCells`, the spec accepts exactly that absence, and `npm run
candidate` gives these three candidates the same decision without them (not adopted). `perf1-wrap.rerun.json` and
`perf2-compile.rerun.json` repeat read fixtures (the latter holds no write cell); `perf1-wrap.rerun.json` was re-run (same variants) for `views-100~prebuilt` and `bulk-insert-json`, the two
fixtures the new write cells flagged (below). `results/probe-bulk-insert.json` is an extra five-trial A/B of `bulk-insert-json`
and `insert` (post-D1 snapshot, 0.1.0, final tree, vanilla), kept because it was written into `results/` by the same command.

### Reading the baseline

- Fixed pb-query overhead per query is about 0.10-0.15 ms over `vanilla-plain` on single-row reads (pk, in-1, rows-1-narrow,
  detail), and grows with chain size: `views-100` (two 100-id queries) is 0.475 ms over vanilla-plain and `views-2` 0.25-0.28 ms.
  Data size barely moves it (small and large scale agree within noise), so it is per-query cost, not per-row SQLite cost.
- Stage split for `pk`: createDbx 0.008, DSL chain 0.05, compile 0.02, and the prebuilt fetch (compile + native execution + scan)
  0.066 against 0.019 for the same query written natively: about 0.045 ms of the fetch is pb-query's own run path (shape,
  builder rewrap, `$dbx.exp`, scan copy). For `views-100` the chain alone costs 0.36 ms (100-value IN lists twice).
- Row conversion dominates wide results for both sides: `rows-100-wide` native scan 0.20 ms, plain conversion +0.57-0.65 ms in
  vanilla too, so pb-query is only 0.05-0.08 ms over `vanilla-plain` there.
- SQL writes cost 0.035-0.062 ms over vanilla per statement (`insert`, `update`, `delete`, both scales); `bulk-insert-json`
  (20 rows) is 0.425 ms over vanilla and `transaction` 0.08-0.11 ms. Record API `update` is 0.016 ms over vanilla and
  `create` 0.061 ms, because 0.1.0 resolves the collection with an extra `_collections` SELECT that vanilla skips (Record
  validation dominates both). `asset-patch` and `claim` (read plus write) are 0.14-0.17 ms over vanilla. These write figures
  are from the per-operation reset re-measurement described under "Re-measurement under the per-operation reset protocol".
- `schema-declare` (one 20-field collection) costs 2.0 ms warm (PERF5 target). Module evaluation happens once per pooled JSVM
  runtime: the first request in a runtime spends about 7 ms in `require` for a pb-query bundle versus 1 ms for vanilla, and a
  second request never re-evaluated the bundle (0/5).
- Instrumentation: the in-VM loop floor (`noop`) is 0.0001 ms/op; an HTTP request adds about 0.15-0.2 ms. HTTP rows for write
  fixtures include the restore statement of the one operation, which touches only the rows that operation wrote.
- Spread: median trial-to-trial p50 range is 6-8 %. Quantisation: a sample is about 10 ms at 1 ms timer resolution, so single
  trial percentiles move in steps of up to about 10 % of a cell's value.
- `keyset` at the large scale costs about 0.7 ms natively (mixed DESC/ASC order over the score index); pb-query adds 0.2 ms.

Remaining bottlenecks to look at (not yet attributed to PERF items): DSL chain construction and the dbx run path for
single-row reads, long IN lists in chains, the per-query result shape, and schema declaration cost.

## post-D1

- Run: `npm run perf -- --name post-d1 --variants worktree,vanilla-native,vanilla-plain`, created 2026-12-09T11:39Z, same
  environment, scales and protocol as the baseline. `worktree` is pb-query right after the D1 fix (`scan` unwraps nullable
  slots with `valueOf()` and keeps NULL as `null`); the same source is kept as `.snapshots/post-d1` (gitignored) so later
  candidate runs can pair against it with `post-d1=dir:tests/perf/.snapshots/post-d1`.
- `nullable`, `left-join` and `aggregate` are now `ok` (rows equal to vanilla, JS primitives); no fixture is `differing`.
  Statement counts and plans are unchanged.
- Cost of the fix: within noise. The nullable fixtures run at the baseline's p50 (`nullable` 0.170, `left-join` 0.217,
  `aggregate` 0.200-0.217 ms), and every working-tree cell is within ±12 % of its baseline p50 (median trial spread 5-7 %). Its write cells were re-measured under the per-operation reset protocol (see the re-measurement table above).
  These are the post-D1 numbers the PERF work has to improve.

### small scale ({"items":1000,"owners":100,"eventsPerItem":5,"tokens":1000})

| fixture | stmts | worktree p50 / p95 | vanilla-native p50 / p95 | vanilla-plain p50 / p95 | worktree over plain p50 | worktree HTTP p50 | vanilla-plain HTTP p50 |
|---|---:|---:|---:|---:|---:|---:|---:|
| noop | 0 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 | 0.167 | 0.165 |
| pk | 1 | 0.125 / 0.138 | 0.019 / 0.019 | 0.021 / 0.021 | 0.103 | 0.286 | 0.176 |
| pk-vary | 1 | 0.125 / 0.138 | 0.019 / 0.021 | 0.021 / 0.024 | 0.103 | 0.281 | 0.172 |
| shape-vary | 1 | 0.125 / 0.125 | 0.018 / 0.019 | 0.019 / 0.021 | 0.105 | 0.260 | 0.153 |
| in-1 | 1 | 0.139 / 0.139 | 0.019 / 0.019 | 0.021 / 0.021 | 0.117 | 0.269 | 0.153 |
| in-2 | 1 | 0.141 / 0.156 | 0.025 / 0.026 | 0.027 / 0.030 | 0.113 | 0.279 | 0.162 |
| in-20 | 1 | 0.217 / 0.239 | 0.063 / 0.069 | 0.086 / 0.093 | 0.132 | 0.355 | 0.222 |
| in-100 | 1 | 0.529 / 0.588 | 0.217 / 0.239 | 0.333 / 0.367 | 0.196 | 0.668 | 0.470 |
| rows-1-narrow | 1 | 0.152 / 0.170 | 0.019 / 0.021 | 0.021 / 0.021 | 0.131 | 0.284 | 0.148 |
| rows-10-narrow | 1 | 0.170 / 0.186 | 0.023 / 0.023 | 0.034 / 0.035 | 0.135 | 0.292 | 0.160 |
| rows-100-narrow | 1 | 0.294 / 0.324 | 0.055 / 0.060 | 0.156 / 0.156 | 0.138 | 0.410 | 0.274 |
| rows-1-wide | 1 | 0.250 / 0.256 | 0.047 / 0.047 | 0.051 / 0.056 | 0.199 | 0.367 | 0.181 |
| rows-10-wide | 1 | 0.313 / 0.313 | 0.059 / 0.064 | 0.125 / 0.128 | 0.188 | 0.423 | 0.252 |
| rows-100-wide | 1 | 0.909 / 0.923 | 0.200 / 0.200 | 0.769 / 0.846 | 0.140 | 0.998 | 0.915 |
| nullable | 1 | 0.170 / 0.186 | 0.039 / 0.039 | 0.051 / 0.051 | 0.119 | 0.323 | 0.199 |
| left-join | 1 | 0.217 / 0.239 | 0.051 / 0.051 | 0.063 / 0.069 | 0.155 | 0.356 | 0.203 |
| aggregate | 1 | 0.200 / 0.220 | 0.029 / 0.032 | 0.035 / 0.039 | 0.165 | 0.337 | 0.167 |
| raw-condition | 1 | 0.278 / 0.306 | 0.109 / 0.111 | 0.125 / 0.138 | 0.153 | 0.416 | 0.258 |
| keyset | 1 | 0.250 / 0.275 | 0.066 / 0.069 | 0.086 / 0.094 | 0.165 | 0.381 | 0.215 |
| partial-index | 1 | 0.185 / 0.200 | 0.021 / 0.024 | 0.033 / 0.033 | 0.152 | 0.300 | 0.153 |
| insert | 1 | 0.116 / 0.130 | 0.056 / 0.066 | 0.055 / 0.066 | 0.062 | 0.315 | 0.249 |
| update | 1 | 0.077 / 0.086 | 0.021 / 0.028 | 0.023 / 0.026 | 0.053 | 0.268 | 0.205 |
| delete | 1 | 0.059 / 0.070 | 0.023 / 0.026 | 0.023 / 0.026 | 0.036 | 0.252 | 0.207 |
| bulk-insert-json | 1 | 0.643 / 0.733 | 0.200 / 0.222 | 0.196 / 0.239 | 0.447 | 0.761 | 0.352 |
| transaction | 2 | 0.186 / 0.220 | 0.078 / 0.086 | 0.078 / 0.090 | 0.108 | 0.382 | 0.261 |
| record-create | 2 | 0.132 / 0.153 | 0.066 / 0.073 | 0.070 / 0.078 | 0.061 | 0.323 | 0.232 |
| record-update | 2 | 0.078 / 0.094 | 0.059 / 0.064 | 0.063 / 0.075 | 0.016 | 0.243 | 0.227 |
| record-save | 1 | unsupported | 0.031 / 0.036 | 0.039 / 0.041 | - | - | 0.208 |
| detail | 1 | 0.185 / 0.204 | 0.035 / 0.035 | 0.039 / 0.039 | 0.146 | 0.312 | 0.160 |
| views-2 | 2 | 0.313 / 0.344 | 0.053 / 0.056 | 0.059 / 0.064 | 0.254 | 0.435 | 0.190 |
| views-100 | 2 | 1.000 / 1.100 | 0.400 / 0.440 | 0.625 / 0.625 | 0.375 | 1.136 | 0.734 |
| verify | 2 | 0.250 / 0.275 | 0.039 / 0.043 | 0.043 / 0.047 | 0.207 | 0.380 | 0.170 |
| asset-patch | 2 | 0.200 / 0.240 | 0.051 / 0.056 | 0.051 / 0.056 | 0.149 | 0.359 | 0.204 |
| claim | 2 | 0.206 / 0.240 | 0.051 / 0.059 | 0.051 / 0.056 | 0.155 | 0.355 | 0.196 |
| schema-declare | - | 2.000 / 2.200 | unsupported | unsupported | - | 2.054 | - |
| adapter-dbx | - | 0.008 / 0.008 | unsupported | unsupported | - | 0.163 | - |
| adapter-records | - | 0.003 / 0.003 | unsupported | unsupported | - | 0.146 | - |
| pk~chain | - | 0.055 / 0.060 | unsupported | unsupported | - | 0.201 | - |
| pk~compile | - | 0.078 / 0.078 | unsupported | unsupported | - | 0.210 | - |
| pk~prebuilt | - | 0.066 / 0.073 | unsupported | unsupported | - | 0.266 | - |
| rows-100-wide~chain | - | 0.116 / 0.120 | unsupported | unsupported | - | 0.243 | - |
| rows-100-wide~compile | - | 0.145 / 0.153 | unsupported | unsupported | - | 0.268 | - |
| rows-100-wide~prebuilt | - | 0.769 / 0.846 | unsupported | unsupported | - | 1.003 | - |
| views-100~chain | - | 0.370 / 0.407 | unsupported | unsupported | - | 0.506 | - |
| views-100~compile | - | 0.455 / 0.500 | unsupported | unsupported | - | 0.606 | - |
| views-100~prebuilt | - | 0.667 / 0.688 | unsupported | unsupported | - | 1.173 | - |
| insert~chain | - | 0.043 / 0.043 | unsupported | unsupported | - | 0.201 | - |
| insert~compile | - | 0.055 / 0.059 | unsupported | unsupported | - | 0.204 | - |
| insert~prebuilt | - | 0.051 / 0.066 | unsupported | unsupported | - | 0.243 | - |

Stage costs (ms/op, p50), variant worktree:

| fixture | createDbx | chain | compile | prebuilt fetch | native execute | conversion | full | over vanilla-plain |
|---|---:|---:|---:|---:|---:|---:|---:|
| pk | 0.008 | 0.047 | 0.024 | 0.066 | 0.019 | 0.002 | 0.125 | 0.103 |
| rows-100-wide | 0.008 | 0.108 | 0.028 | 0.769 | 0.200 | 0.569 | 0.909 | 0.140 |
| views-100 | 0.008 | 0.363 | 0.084 | 0.667 | 0.400 | 0.225 | 1.000 | 0.375 |
| insert | 0.008 | 0.035 | 0.012 | 0.051 | 0.056 | -0.001 | 0.116 | 0.062 |

Global: {"floorMs":0.0001,"schemaDeclareMs":2,"createDbxMs":0.0078,"createRecordsMs":0.0027}

Trial-to-trial p50 spread (max-min)/p50 over ok cells: median 0.056, max 0.152

### large scale ({"items":20000,"owners":2000,"eventsPerItem":5,"tokens":20000})

| fixture | stmts | worktree p50 / p95 | vanilla-native p50 / p95 | vanilla-plain p50 / p95 | worktree over plain p50 | worktree HTTP p50 | vanilla-plain HTTP p50 |
|---|---:|---:|---:|---:|---:|---:|---:|
| noop | 0 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 | 0.162 | 0.159 |
| pk | 1 | 0.125 / 0.138 | 0.019 / 0.019 | 0.021 / 0.021 | 0.103 | 0.283 | 0.171 |
| pk-vary | 1 | 0.125 / 0.139 | 0.019 / 0.021 | 0.021 / 0.024 | 0.104 | 0.280 | 0.168 |
| shape-vary | 1 | 0.125 / 0.145 | 0.019 / 0.020 | 0.019 / 0.021 | 0.105 | 0.260 | 0.150 |
| in-1 | 1 | 0.139 / 0.153 | 0.019 / 0.021 | 0.021 / 0.024 | 0.117 | 0.263 | 0.147 |
| in-2 | 1 | 0.141 / 0.156 | 0.025 / 0.028 | 0.027 / 0.030 | 0.113 | 0.279 | 0.157 |
| in-20 | 1 | 0.233 / 0.239 | 0.066 / 0.070 | 0.093 / 0.103 | 0.139 | 0.359 | 0.218 |
| in-100 | 1 | 0.556 / 0.611 | 0.233 / 0.256 | 0.370 / 0.400 | 0.185 | 0.692 | 0.483 |
| rows-1-narrow | 1 | 0.156 / 0.172 | 0.019 / 0.021 | 0.021 / 0.021 | 0.135 | 0.278 | 0.144 |
| rows-10-narrow | 1 | 0.170 / 0.186 | 0.023 / 0.023 | 0.033 / 0.036 | 0.136 | 0.290 | 0.155 |
| rows-100-narrow | 1 | 0.281 / 0.313 | 0.055 / 0.060 | 0.156 / 0.156 | 0.125 | 0.403 | 0.271 |
| rows-1-wide | 1 | 0.237 / 0.256 | 0.047 / 0.047 | 0.051 / 0.056 | 0.186 | 0.369 | 0.177 |
| rows-10-wide | 1 | 0.313 / 0.313 | 0.059 / 0.064 | 0.118 / 0.128 | 0.194 | 0.422 | 0.249 |
| rows-100-wide | 1 | 0.833 / 0.917 | 0.185 / 0.204 | 0.769 / 0.846 | 0.064 | 0.987 | 0.923 |
| nullable | 1 | 0.170 / 0.186 | 0.039 / 0.043 | 0.051 / 0.056 | 0.119 | 0.337 | 0.208 |
| left-join | 1 | 0.217 / 0.239 | 0.051 / 0.056 | 0.066 / 0.073 | 0.151 | 0.379 | 0.215 |
| aggregate | 1 | 0.217 / 0.220 | 0.030 / 0.033 | 0.039 / 0.039 | 0.179 | 0.350 | 0.175 |
| raw-condition | 1 | 0.281 / 0.306 | 0.101 / 0.111 | 0.125 / 0.138 | 0.156 | 0.417 | 0.261 |
| keyset | 1 | 0.917 / 1.000 | 0.733 / 0.800 | 0.733 / 0.800 | 0.183 | 1.170 | 0.971 |
| partial-index | 1 | 0.185 / 0.203 | 0.023 / 0.023 | 0.033 / 0.036 | 0.152 | 0.341 | 0.188 |
| insert | 1 | 0.094 / 0.103 | 0.037 / 0.044 | 0.039 / 0.043 | 0.055 | 0.320 | 0.248 |
| update | 1 | 0.078 / 0.107 | 0.029 / 0.043 | 0.031 / 0.037 | 0.047 | 0.258 | 0.197 |
| delete | 1 | 0.055 / 0.069 | 0.023 / 0.026 | 0.023 / 0.026 | 0.031 | 0.243 | 0.203 |
| bulk-insert-json | 1 | 0.667 / 0.733 | 0.200 / 0.239 | 0.196 / 0.239 | 0.471 | 0.774 | 0.354 |
| transaction | 2 | 0.184 / 0.395 | 0.085 / 0.170 | 0.085 / 0.170 | 0.100 | 0.368 | 0.262 |
| record-create | 2 | 0.105 / 0.120 | 0.039 / 0.043 | 0.046 / 0.047 | 0.060 | 0.283 | 0.207 |
| record-update | 2 | 0.084 / 0.094 | 0.059 / 0.064 | 0.060 / 0.073 | 0.025 | 0.231 | 0.209 |
| record-save | 1 | unsupported | 0.033 / 0.037 | 0.039 / 0.043 | - | - | 0.212 |
| detail | 1 | 0.185 / 0.204 | 0.035 / 0.039 | 0.039 / 0.041 | 0.146 | 0.355 | 0.198 |
| views-2 | 2 | 0.323 / 0.360 | 0.055 / 0.060 | 0.061 / 0.064 | 0.262 | 0.473 | 0.219 |
| views-100 | 2 | 1.100 / 1.200 | 0.455 / 0.455 | 0.625 / 0.688 | 0.475 | 1.245 | 0.814 |
| verify | 2 | 0.261 / 0.275 | 0.043 / 0.043 | 0.047 / 0.047 | 0.214 | 0.418 | 0.214 |
| asset-patch | 2 | 0.200 / 0.300 | 0.055 / 0.077 | 0.056 / 0.084 | 0.144 | 0.366 | 0.208 |
| claim | 2 | 0.217 / 0.261 | 0.050 / 0.069 | 0.053 / 0.069 | 0.165 | 0.363 | 0.193 |
| schema-declare | - | 2.000 / 2.200 | unsupported | unsupported | - | 2.059 | - |
| adapter-dbx | - | 0.008 / 0.009 | unsupported | unsupported | - | 0.165 | - |
| adapter-records | - | 0.003 / 0.003 | unsupported | unsupported | - | 0.145 | - |
| pk~chain | - | 0.055 / 0.060 | unsupported | unsupported | - | 0.198 | - |
| pk~compile | - | 0.078 / 0.078 | unsupported | unsupported | - | 0.212 | - |
| pk~prebuilt | - | 0.066 / 0.073 | unsupported | unsupported | - | 0.264 | - |
| rows-100-wide~chain | - | 0.116 / 0.116 | unsupported | unsupported | - | 0.242 | - |
| rows-100-wide~compile | - | 0.141 / 0.156 | unsupported | unsupported | - | 0.269 | - |
| rows-100-wide~prebuilt | - | 0.769 / 0.846 | unsupported | unsupported | - | 0.989 | - |
| views-100~chain | - | 0.367 / 0.400 | unsupported | unsupported | - | 0.504 | - |
| views-100~compile | - | 0.500 / 0.500 | unsupported | unsupported | - | 0.611 | - |
| views-100~prebuilt | - | 0.667 / 0.733 | unsupported | unsupported | - | 1.188 | - |
| insert~chain | - | 0.043 / 0.047 | unsupported | unsupported | - | 0.202 | - |
| insert~compile | - | 0.055 / 0.060 | unsupported | unsupported | - | 0.207 | - |
| insert~prebuilt | - | 0.055 / 0.063 | unsupported | unsupported | - | 0.241 | - |

Stage costs (ms/op, p50), variant worktree:

| fixture | createDbx | chain | compile | prebuilt fetch | native execute | conversion | full | over vanilla-plain |
|---|---:|---:|---:|---:|---:|---:|---:|
| pk | 0.008 | 0.047 | 0.024 | 0.066 | 0.019 | 0.002 | 0.125 | 0.103 |
| rows-100-wide | 0.008 | 0.108 | 0.024 | 0.769 | 0.185 | 0.584 | 0.833 | 0.064 |
| views-100 | 0.008 | 0.359 | 0.133 | 0.667 | 0.455 | 0.171 | 1.100 | 0.475 |
| insert | 0.008 | 0.035 | 0.012 | 0.055 | 0.037 | 0.002 | 0.094 | 0.055 |

Global: {"floorMs":0.0001,"schemaDeclareMs":2,"createDbxMs":0.0078,"createRecordsMs":0.0027}

Trial-to-trial p50 spread (max-min)/p50 over ok cells: median 0.066, max 0.986

### Cold (first request after a fresh small-scale start, median of 5)

| fixture | variant | HTTP ms | require ms | first op ms | evaluated on 1st / 2nd request |
|---|---|---:|---:|---:|---|
| pk | worktree | 8.449 | 7 | 0 | 5/5, 0/5 |
| pk | vanilla-native | 2.451 | 1 | 0 | 5/5, 0/5 |
| pk | vanilla-plain | 2.430 | 1 | 0 | 5/5, 0/5 |
| views-100 | worktree | 9.366 | 7 | 1 | 5/5, 0/5 |
| views-100 | vanilla-native | 3.043 | 1 | 0 | 5/5, 0/5 |
| views-100 | vanilla-plain | 3.290 | 1 | 1 | 5/5, 0/5 |

VM: {"distinctRuntimes":10,"requests":1160,"evaluatedRequests":30,"requireCacheScope":"per pooled JSVM runtime: a bundle is evaluated on the first require in each runtime and served from that runtime's require cache afterwards"}
Bundles: worktree 65483 B, vanilla-native 17370 B, vanilla-plain 17364 B, runtime 9635 B

## PERF candidates

Each candidate follows DEC-006: snapshot `packages/pb-query/src` as the candidate's `before`, apply one change, then run
`npm run perf -- --name <id> --candidate --scales small --variants post-d1=dir:tests/perf/.snapshots/post-d1,before=dir:tests/perf/.snapshots/<id>-before,worktree`
(every fixture, 5 paired trials of 200 samples, small scale). `npm run candidate -w tests/perf -- <id> --targets <fixtures>` applies the rule and prints the
tables below. A change is kept when the median p50 gain of its targeted fixtures exceeds their median small-scale trial
spread in `post-d1.json`, both against the post-D1 code and against its `before` snapshot. It must also make no fixture slower
than post-D1 beyond that fixture's spread. A flagged slowdown on a non-targeted fixture is rerun alone with the same three variants
(`<id>.rerun.json`) and counts only if it repeats (UD-006). Withdrawn candidates are restored from their `before` snapshot. Medians are ms/op p50 on the small scale.

### perf1-wrap: PERF1 (1) shared builder methods

- File: `results/candidates/perf1-wrap.json`, rerun `results/candidates/perf1-wrap.rerun.json`. `before` is the post-D1 code.
- Change: `createDbx`, the dbx select/compound wrappers (`dbx.ts`) and the DSL select/compound builders (`createSelectStart` in `dsl/sql.ts`)
  stop building a fresh set of member closures on every chained call. Each call now creates one frozen object whose methods are
  shared and read the immutable node/query from `this`; app and `$dbx` sit under module-private symbols. Branch independence,
  freezing and the fetchFirst/fetchOne limits are unchanged (`packages/pb-query/tests/builder-reuse.test.ts`).
- Targeted stage share (post-d1.json, small, `pk`): createDbx 0.008 + DSL chain 0.047 of 0.125 ms, 44 %.

| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | vs before | post-d1.json spread |
|---|---:|---:|---:|---:|---:|---:|
| pk | 0.1250 | 0.1250 | 0.0935 | 25.2 % | 25.2 % | 5.3 % |
| pk-vary | 0.1250 | 0.1279 | 0.0935 | 25.2 % | 26.9 % | 5.3 % |
| shape-vary | 0.1250 | 0.1250 | 0.0935 | 25.2 % | 25.2 % | 9.3 % |
| in-1 | 0.1406 | 0.1356 | 0.0935 | 33.5 % | 31.0 % | 5.3 % |
| in-2 | 0.1471 | 0.1406 | 0.1087 | 26.1 % | 22.7 % | 12.4 % |
| rows-1-narrow | 0.1563 | 0.1563 | 0.1010 | 35.4 % | 35.4 % | 5.4 % |
| rows-1-wide | 0.2326 | 0.2326 | 0.1864 | 19.9 % | 19.9 % | 7.0 % |
| detail | 0.1852 | 0.1852 | 0.1389 | 25.0 % | 25.0 % | 0.0 % |
| views-2 | 0.3125 | 0.3226 | 0.2326 | 25.6 % | 27.9 % | 6.7 % |
| verify | 0.2500 | 0.2500 | 0.1852 | 25.9 % | 25.9 % | 5.3 % |
| adapter-dbx | 0.0078 | 0.0078 | 0.0037 | 52.6 % | 52.6 % | 10.3 % |
| pk~chain | 0.0558 | 0.0546 | 0.0292 | 47.7 % | 46.5 % | 7.1 % |

Targeted median gain: 25.6 % vs post-D1, 25.9 % vs before; targeted median spread 5.4 %.
Fixtures slower than post-D1 beyond their spread: bulk-insert-json (6.7 % > 6.5 %), views-100~prebuilt (10.0 % > 6.3 %).
Rerun (candidates/perf1-wrap.rerun.json): bulk-insert-json -3.0 % vs post-D1 (positive = slower), views-100~prebuilt -2.6 % vs post-D1 (positive = slower); reproduced regressions: none.
Decision: adopted.

### perf1-fetch: PERF1 (2) fetchFirst/fetchOne without a rebuilt query

- File: `results/candidates/perf1-fetch.json`. `before` includes perf1-wrap.
- Change: on select queries, `fetchFirst`/`fetchOne` no longer build a new limited query (patchNode plus a new builder) per call. `runSelect` compiles
  the query once and caps the compiled limit with the same rule (fetchFirst: min of the existing limit and 1; fetchOne: probe of 2).
  Compound queries keep the rebuilt limit, because their limit is rendered into the SQL text.
- Targeted stage share (post-d1.json, small, `pk`): prebuilt fetch (limit rebuild, compile, execute, scan) 0.066 of 0.125 ms, 53 %.

| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | vs before | post-d1.json spread |
|---|---:|---:|---:|---:|---:|---:|
| pk | 0.1279 | 0.0935 | 0.0859 | 32.8 % | 8.1 % | 5.3 % |
| pk-vary | 0.1316 | 0.0935 | 0.0855 | 35.0 % | 8.6 % | 5.3 % |
| shape-vary | 0.1279 | 0.0855 | 0.0781 | 38.9 % | 8.7 % | 9.3 % |
| detail | 0.1852 | 0.1389 | 0.1316 | 28.9 % | 5.3 % | 0.0 % |
| verify | 0.2500 | 0.1852 | 0.1695 | 32.2 % | 8.5 % | 5.3 % |
| asset-patch | 0.1957 | 0.1695 | 0.1695 | 13.4 % | 0.0 % | 8.7 % |
| claim | 0.2188 | 0.1695 | 0.1719 | 21.4 % | -1.4 % | 9.7 % |
| pk~prebuilt | 0.0662 | 0.0625 | 0.0508 | 23.3 % | 18.7 % | 11.2 % |

Targeted median gain: 28.9 % vs post-D1, 8.1 % vs before; targeted median spread 5.3 %.
Fixtures slower than post-D1 beyond their spread: none.
Decision: adopted.

### perf2-compile: PERF2 (3) compile allocations

- File: `results/candidates/perf2-compile.json`, rerun `results/candidates/perf2-compile.rerun.json`. `before` includes perf1-wrap and perf1-fetch.
- Change tried: `renderer()` in `compiler/sql.ts` became a class with shared methods (no per-compile closures), and IN lists,
  AND/OR chains and raw fragments were rendered with loops instead of `map().join()`.
- Targeted stage share (post-d1.json, small): compile is 0.024 of 0.125 ms for `pk` (19 %) and 0.084 of 1.0 ms for `views-100` (8 %).
- Withdrawn: no measurable gain over `before` (compile cells unchanged, IN-100 and views-100~compile within noise or slower).
  `compiler/sql.ts` was restored from the `before` snapshot.

| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | vs before | post-d1.json spread |
|---|---:|---:|---:|---:|---:|---:|
| in-20 | 0.2174 | 0.1852 | 0.1864 | 14.3 % | -0.6 % | 7.0 % |
| in-100 | 0.5263 | 0.5000 | 0.5263 | 0.0 % | -5.3 % | 9.3 % |
| views-100 | 1.0000 | 1.0000 | 1.0000 | 0.0 % | 0.0 % | 10.0 % |
| pk~compile | 0.0781 | 0.0467 | 0.0467 | 40.2 % | 0.0 % | 0.0 % |
| rows-100-wide~compile | 0.1389 | 0.0935 | 0.0935 | 32.7 % | 0.0 % | 5.7 % |
| views-100~compile | 0.4545 | 0.3704 | 0.4348 | 4.3 % | -17.4 % | 10.0 % |
| insert~compile | 0.0546 | 0.0508 | 0.0508 | 7.0 % | 0.0 % | 3.7 % |

Targeted median gain: 7.0 % vs post-D1, 0.0 % vs before; targeted median spread 7.0 %.
Fixtures slower than post-D1 beyond their spread: views-100~prebuilt (7.1 % > 6.3 %).
Rerun (candidates/perf2-compile.rerun.json): views-100~prebuilt 0.0 % vs post-D1 (positive = slower); reproduced regressions: none.
Decision: not adopted.

### perf2-patch: PERF2 (4) patchNode copy

- File: `results/candidates/perf2-patch.json`. `before` includes perf1-wrap and perf1-fetch (perf2-compile withdrawn).
- Change: `patchNode` (`ast/nodes.ts`) copies with `Object.freeze(Object.assign({}, node, patch))` instead of object spread. With target
  es2015, esbuild lowers object spread to a helper that copies key by key and also scans own symbols on every chained call.
  Nodes stay frozen and are never mutated.
- Targeted stage share (post-d1.json, small): DSL chain is 0.047 of 0.125 ms for `pk` (38 %) and 0.36 of 1.0 ms for `views-100` (36 %).

| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | vs before | post-d1.json spread |
|---|---:|---:|---:|---:|---:|---:|
| pk | 0.1250 | 0.0855 | 0.0781 | 37.5 % | 8.7 % | 5.3 % |
| detail | 0.1852 | 0.1316 | 0.1163 | 37.2 % | 11.6 % | 0.0 % |
| views-2 | 0.3125 | 0.2326 | 0.2000 | 36.0 % | 14.0 % | 6.7 % |
| pk~chain | 0.0585 | 0.0292 | 0.0234 | 60.0 % | 19.9 % | 7.1 % |
| rows-100-wide~chain | 0.1111 | 0.0625 | 0.0472 | 57.5 % | 24.5 % | 6.5 % |
| views-100~chain | 0.3704 | 0.2778 | 0.2500 | 32.5 % | 10.0 % | 1.0 % |
| insert~chain | 0.0429 | 0.0391 | 0.0331 | 22.8 % | 15.3 % | 0.2 % |

Targeted median gain: 37.2 % vs post-D1, 14.0 % vs before; targeted median spread 5.3 %.
Fixtures slower than post-D1 beyond their spread: none.
Decision: adopted.

### State after PERF1/PERF2

Adopted: perf1-wrap, perf1-fetch, perf2-patch. Withdrawn: perf2-compile. The PK lookup goes from 0.125 ms (post-D1) to
0.078 ms against 0.021 ms for `vanilla-plain` (perf2-patch file and post-d1.json). The remaining per-query overhead is in the
run path (shape, `$dbx.exp`, scan) and in schema/field work, which belong to the PERF3-PERF6 units.

### perf3-scan: PERF3 (1) one-pass scan

- File: `results/candidates/perf3-scan.json`. `before` includes perf1-wrap, perf1-fetch and perf2-patch (perf2-compile withdrawn).
- Change tried: `rowShape` returned the output keys and nullable flags it already computes along with the DynamicModel shape, and
  `scan` copied the native rows in one indexed loop: no `Object.keys(shape)` and nullable recomputation per query, no `toArray`
  intermediate array and no per-row `forEach` closure.
- Targeted stage share (post-d1.json, small, `rows-100-wide`): scan plus conversion is the prebuilt fetch minus compile and native
  execute, 0.541 of 0.909 ms (60 %). That prebuilt fetch (0.769) already equals `vanilla-plain` (0.769), so almost all of the stage is
  the per-cell read from the native model that vanilla also pays.
- Withdrawn: no gain over `before` (targeted median 0.0 %). `dbx.ts` was restored from the `before` snapshot.
  The gains against post-D1 come from the PERF1/PERF2 changes already in `before`.

| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | vs before | post-d1.json spread |
|---|---:|---:|---:|---:|---:|---:|
| in-20 | 0.2174 | 0.1695 | 0.1695 | 22.0 % | 0.0 % | 7.0 % |
| in-100 | 0.5263 | 0.5000 | 0.5000 | 5.0 % | 0.0 % | 9.3 % |
| rows-10-narrow | 0.1695 | 0.1010 | 0.0935 | 44.8 % | 7.4 % | 1.4 % |
| rows-100-narrow | 0.2813 | 0.2250 | 0.1957 | 30.4 % | 13.0 % | 4.3 % |
| rows-10-wide | 0.3125 | 0.2326 | 0.2326 | 25.6 % | 0.0 % | 0.0 % |
| rows-100-wide | 0.8462 | 0.7857 | 0.8462 | 0.0 % | -7.7 % | 7.8 % |
| views-100 | 1.0000 | 0.9091 | 0.9167 | 8.3 % | -0.8 % | 10.0 % |
| rows-100-wide~prebuilt | 0.7692 | 0.7857 | 0.7857 | -2.1 % | 0.0 % | 9.3 % |
| views-100~prebuilt | 0.6250 | 0.6667 | 0.6250 | 0.0 % | 6.3 % | 6.3 % |

Targeted median gain: 8.3 % vs post-D1, 0.0 % vs before; targeted median spread 7.0 %.
Fixtures slower than post-D1 beyond their spread: none.
Decision: not adopted.

### perf3-model: PERF3 (2) DynamicModel/arrayOf reuse across executions

- No timing file: the change was not made, so there are no before/after medians. The gate DEC-008 sets for this candidate is a real-JSVM
  test, `specs/scan-paths.spec.ts` ("never writes scanned values into the DynamicModel template, and appends to an arrayOf result that is
  scanned again"). On PocketBase 0.40.6 a DynamicModel template keeps its defaults after rows are scanned through it. A second `all()` into
  an `arrayOf` result that was already filled appends to the earlier rows instead of replacing them, so `arrayOf` results carry
  state between queries and can never be reused.
- Stage share: a one-off probe in the same JSVM measured `arrayOf(new DynamicModel(shape))` for the 4-column `pk` shape at about
  0.0013 ms per query after subtracting the shape literal: 1.7 % of the current `pk` p50 (0.078 ms) and below its 5.3 % spread in
  `post-d1.json`. A complete `newQuery().bind().all()` PK read was 0.0125 ms in the same probe.
- Reason: reusing only the template could save at most that 0.0013 ms per query, which DES-003 cannot measure against the spread. DES-004
  also forbids keeping a scan model beyond a request or transaction, and a module-level cache would live as long as the pooled JSVM
  runtime. Inside the allowed scope (one adapter or one builder), every fixture except the `~prebuilt` stage cells builds its query
  per operation, so a shape would never be seen twice.
- Decision: not adopted.

### perf4-path: PERF4 (3) one execution path for every select

- File: `results/candidates/perf4-path.json`. `before` includes perf1-wrap, perf1-fetch and perf2-patch (perf2-compile and perf3-scan withdrawn).
- Change: `runSelect` runs every select as `app.db().newQuery(selectSql(parts)).bind(parts.params).all(rows)` instead of rebuilding it on
  the native select builder (`select().from().where($dbx.exp())...`) when the query has no sql fragment. The text is the same compiled
  select that raw and compound queries already ran. Params are the same, bound once, and the fetchFirst/fetchOne cap is still applied
  to `parts.limit` before the text is rendered. Statement counts and plans are unchanged (equivalence spec).
- Targeted stage share (post-d1.json, small, `pk`): the run path is the prebuilt fetch minus compile and native execute (shape,
  `$dbx.exp` and builder calls, scan), 0.023 of 0.125 ms (18 %). A one-off JSVM probe measured a complete
  `newQuery().bind().all()` PK read at 0.0125 ms, against 0.0195 ms for `vanilla-native` on the select builder.

| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | vs before | post-d1.json spread |
|---|---:|---:|---:|---:|---:|---:|
| pk | 0.1250 | 0.0781 | 0.0703 | 43.8 % | 10.0 % | 5.3 % |
| pk-vary | 0.1279 | 0.0781 | 0.0703 | 45.0 % | 10.0 % | 5.3 % |
| shape-vary | 0.1250 | 0.0741 | 0.0699 | 44.1 % | 5.7 % | 9.3 % |
| in-1 | 0.1316 | 0.0855 | 0.0781 | 40.7 % | 8.7 % | 5.3 % |
| in-2 | 0.1447 | 0.0940 | 0.0855 | 40.9 % | 9.0 % | 12.4 % |
| rows-1-narrow | 0.1563 | 0.0841 | 0.0781 | 50.0 % | 7.1 % | 5.4 % |
| rows-1-wide | 0.2326 | 0.1695 | 0.1563 | 32.8 % | 7.8 % | 7.0 % |
| nullable | 0.1695 | 0.1163 | 0.1163 | 31.4 % | 0.0 % | 11.6 % |
| left-join | 0.2174 | 0.1563 | 0.1389 | 36.1 % | 11.1 % | 3.7 % |
| aggregate | 0.2000 | 0.1389 | 0.1316 | 34.2 % | 5.3 % | 8.7 % |
| keyset | 0.2500 | 0.1695 | 0.1695 | 32.2 % | 0.0 % | 7.6 % |
| partial-index | 0.1852 | 0.1163 | 0.1163 | 37.2 % | 0.0 % | 2.8 % |
| detail | 0.1800 | 0.1163 | 0.1047 | 41.8 % | 10.0 % | 0.0 % |
| views-2 | 0.3125 | 0.2000 | 0.1852 | 40.7 % | 7.4 % | 6.7 % |
| verify | 0.2500 | 0.1563 | 0.1563 | 37.5 % | 0.0 % | 5.3 % |
| asset-patch | 0.2000 | 0.1471 | 0.1389 | 30.6 % | 5.6 % | 8.7 % |
| claim | 0.2174 | 0.1481 | 0.1406 | 35.3 % | 5.1 % | 9.7 % |
| pk~prebuilt | 0.0662 | 0.0508 | 0.0472 | 28.7 % | 7.1 % | 11.2 % |

Targeted median gain: 37.2 % vs post-D1, 7.1 % vs before; targeted median spread 6.7 %.
Fixtures slower than post-D1 beyond their spread: none.
Decision: adopted.

### d10-builder: D10 raw fragments only in WHERE/ON/HAVING on the native builder

- File: `results/candidates/d10-builder.json`. `before` includes perf4-path, so every select, including `raw-condition`, runs through `newQuery`.
- Change tried: selects whose sql fragments sit only in WHERE, ON or HAVING ran on the native select builder with `$dbx.exp` clauses
  again (plain field items, no expression sorts), while every other select stayed on `newQuery`. Rows, bindings and plans were
  equal on both paths (`specs/scan-paths.spec.ts` for WHERE, ON and HAVING, and the equivalence spec for `raw-condition`).
- Targeted stage share: the same run path as perf4-path (18 % of `pk` in post-d1.json). `raw-condition` is the only fixture with a
  fragment only in WHERE.
- Withdrawn: the builder path is not faster (-1.2 % vs before). `dbx.ts` was restored from the `before` snapshot.

| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | vs before | post-d1.json spread |
|---|---:|---:|---:|---:|---:|---:|
| raw-condition | 0.2778 | 0.2174 | 0.2200 | 20.8 % | -1.2 % | 6.0 % |

Targeted median gain: 20.8 % vs post-D1, -1.2 % vs before; targeted median spread 6.0 %.
Fixtures slower than post-D1 beyond their spread: none.
Decision: not adopted.

### State after PERF3/PERF4 and D10

Adopted: perf4-path. Withdrawn or not made: perf3-scan, perf3-model, d10-builder. The PK lookup is 0.070 ms (perf4-path file)
against 0.125 ms post-D1. Execution path per query shape (`createDbx`):

| query shape | path |
|---|---|
| plain select (fields, expressions, aggregates, joins, GROUP BY/HAVING, ORDER BY, LIMIT/OFFSET, DISTINCT) | `newQuery(compiled select).bind(params).all()` |
| sql fragment in a select item | `newQuery` (same) |
| sql fragment only in WHERE, ON or HAVING (D10) | `newQuery` (same); the `$dbx.exp` builder path was measured and not adopted |
| scalar or EXISTS/IN subquery | `newQuery` (same); derived tables in FROM have no API yet |
| UNION / UNION ALL compound | `newQuery` with the compound text (limit rendered into the text) |
| fetchFirst / fetchOne on a select | `newQuery`; the compiled limit is capped (1, or a probe of 2) before the text is rendered |
| insert / update / delete | `newQuery(text).bind(params).execute()` |

### perf5-bind: PERF5 (1) shared field methods

- File: `results/candidates/perf5-bind.json`. `before` includes perf1-wrap, perf1-fetch, perf2-patch and perf4-path.
- Change: `bindField` (`dsl/field.ts`) stops creating a closure for every comparison, sort and alias member and stops merging the
  member groups with object spread, which esbuild lowers to a key-by-key helper for es2015. This happened for every field of every
  declaration. The methods per field category are built once at module load and read the field's frozen node through `this`.
  Each field is still its own frozen object with the same own enumerable members (`node` first). Declarations, `alias()` copies
  and repeated access keep their identity (`packages/pb-query/tests/field-identity.test.ts`), and literal types are unchanged.
  Methods now need their field as receiver (`field.eq(x)`). A method detached from its field (`const { eq } = field`) is no
  longer supported.
- Targeted stage share (post-d1.json, small): `schema-declare` (one 20-field collection) is the whole schema-init stage, 2.0 ms per
  declaration. That is 16 times the post-D1 `pk` lookup, and every module evaluation pays it once per declared collection.

| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | vs before | post-d1.json spread |
|---|---:|---:|---:|---:|---:|---:|
| schema-declare | 2.0000 | 2.0000 | 0.2000 | 90.0 % | 90.0 % | 0.0 % |

Targeted median gain: 90.0 % vs post-D1, 90.0 % vs before; targeted median spread 0.0 %.
Fixtures slower than post-D1 beyond their spread: none.
Decision: adopted.

Write fixtures, re-measured under the per-operation reset protocol (`reMeasured` run `perf5-bind.writes`; `post-d1`, `before=perf5-bind-before`,
`worktree=perf5-bind-after`, small scale, 5 paired trials of 200 samples); the non-regression check reads these cells, not the
earlier batch-reset figures. Spread is the small-scale `post-d1.json` trial range of the fixture:

| fixture | post-D1 p50 | before p50 | after p50 | vs post-D1 | post-d1.json spread |
|---|---:|---:|---:|---:|---:|
| insert | 0.1163 | 0.1047 | 0.1087 | -6.5 % | 12.8 % |
| update | 0.0769 | 0.0585 | 0.0609 | -20.8 % | 8.7 % |
| delete | 0.0598 | 0.0457 | 0.0472 | -21.1 % | 9.4 % |
| bulk-insert-json | 0.6250 | 0.6250 | 0.6250 | 0.0 % | 6.5 % |
| transaction | 0.1842 | 0.1563 | 0.1563 | -15.1 % | 5.9 % |
| record-create | 0.1375 | 0.1250 | 0.1316 | -4.3 % | 11.4 % |
| record-update | 0.0781 | 0.0841 | 0.0781 | 0.0 % | 9.5 % |
| asset-patch | 0.2000 | 0.1406 | 0.1471 | -26.5 % | 8.7 % |
| claim | 0.2200 | 0.1406 | 0.1471 | -33.1 % | 9.7 % |
| insert~prebuilt | 0.0546 | 0.0546 | 0.0558 | +2.2 % | 15.2 % |

No write fixture is slower than post-D1 beyond its spread (`record-save` is unsupported in the post-D1 and candidate-era
variants), so the decision stands on the corrected cells: adopted. `npm run candidate -w tests/perf -- perf5-bind --targets
schema-declare` reports the same decision on the merged file.

### perf5-declare: PERF5 (2) identifier validation and freezing in declareTable

- No timing file: the change was not made, so there are no before/after medians.
- Stage share: a one-off JSVM probe for one 20-field declaration put the identifier checks (table name, alias and 20 field names)
  at about 0.0044 ms. Copying and freezing the bound fields and the field definitions took about 0.010 ms. Against the
  post-perf5-bind `schema-declare` p50 of 0.2 ms, these are 2 % and 5 %.
- Reason: the identifier checks are the schema validation REQ-005 keeps, and the freezes keep tables and fields immutable
  (DES-004). Only the lowered `{ ...fields }` copy could change, and it is a fraction of the 0.010 ms. That cannot clear
  the DES-003 rule.
- Decision: not adopted.

### perf5-lazy: PERF5 (3) lazy field creation

- Not attempted: DEC-009 allows lazy creation only if shared field methods (perf5-bind) are not adopted. They were adopted.
- Decision: not adopted.

## final

- Run: `npm run perf -- --name final` (default options, recorded in resumable chunks with `--resume`), created
  2026-12-09T18:28Z (2026-12-10 03:28 KST), about 75 minutes of measurement. Tables below: `npm run report -w tests/perf -- final post-d1`.
- Tree: `ee95d33` with every change of this feature uncommitted; variants `0.1.0` (`git:ee95d33`), `worktree` (final pb-query),
  `vanilla-native`, `vanilla-plain`. Same environment, scales and protocol as the baseline (PocketBase 0.40.6, SQLite 3.53.4,
  Node v24.22.1, esbuild 0.28.2, darwin arm64, Apple M5). Bundles: 0.1.0 66.2 KB, worktree 80.0 KB (it carries the new APIs and
  their fixtures), vanilla 21.4 KB.
- Write fixtures (`insert`, `update`, `delete`, `bulk-insert-json`, `json-rows-*`, `transaction`, `record-*`, `asset-patch`, `claim`, `insert~prebuilt`) were re-run on the same tree under the per-operation reset protocol (`reMeasured` in `final.json`, 2026-12-10, both scales, 5 paired trials of 200 samples, same variants); every other cell keeps its original measurement.
- New fixtures for the APIs of this feature, unsupported in 0.1.0: `record-save` (`update(C, record, data)`), `json-rows-insert`,
  `json-rows-update`, `keyset-bounded`, `derived-count`, `cross-join`, `record-sql-read`, `dbx-exp`. Each has the rows, statement
  count and plans of its hand-written version (spec). The vanilla `record-create` now uses `findCachedCollectionByNameOrId` like
  pb-query since R8, so 0.1.0 runs one more statement there (`_collections` SELECT) than vanilla and the working tree.
- `keyset` keeps the 0.1.0 API call, but the working tree now renders it with the D4 outer bound while vanilla keeps the 0.1.0
  OR-only text. The plan text is the same (`SEARCH ... (score<?)`), yet at the large scale the OR-only query takes 0.73 ms and
  the bounded one 0.16 ms, so the `keyset` rows there compare different SQL. `keyset-bounded` is the equal-SQL comparison.

<!-- report:begin (generated by npm run report -w tests/perf; do not edit) -->

Generated from `results/final.json` (created 2026-12-09T18:28:15.560Z) and `results/post-d1.json`. Times are ms per operation
in the JSVM: medians over the paired trials of each cell's trial p50/p95; the trial range is the min-max of the trial p50s.
Overhead is worktree minus vanilla-plain (native dbx with the same plain-object conversion).

#### Budget, small scale

| fixture | stmts | vanilla-plain p50 / p95 | worktree p50 / p95 | p50 overhead / budget | p95 overhead / budget | worktree p50 trial range | vanilla-plain p50 trial range | budget |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| pk | 1 | 0.021 / 0.021 | 0.077 / 0.086 | 0.055 / 0.200 | 0.064 / 0.500 | 0.077-0.078 | 0.021-0.021 | met |
| pk-vary | 1 | 0.021 / 0.024 | 0.078 / 0.086 | 0.057 / 0.200 | 0.062 / 0.500 | 0.077-0.082 | 0.021-0.021 | met |
| shape-vary | 1 | 0.019 / 0.021 | 0.078 / 0.078 | 0.059 / 0.200 | 0.057 / 0.500 | 0.078-0.078 | 0.019-0.019 | met |
| in-1 | 1 | 0.021 / 0.021 | 0.086 / 0.094 | 0.064 / 0.200 | 0.073 / 0.500 | 0.086-0.086 | 0.021-0.021 | met |
| in-2 | 1 | 0.027 / 0.030 | 0.093 / 0.103 | 0.066 / 0.200 | 0.073 / 0.500 | 0.093-0.094 | 0.026-0.027 | met |
| in-20 | 1 | 0.086 / 0.093 | 0.170 / 0.186 | 0.084 / 0.200 | 0.093 / 0.500 | 0.167-0.172 | 0.084-0.093 | met |
| in-100 | 1 | 0.333 / 0.367 | 0.500 / 0.550 | 0.167 / 0.200 | 0.183 / 0.500 | 0.500-0.500 | 0.333-0.333 | met |
| rows-1-narrow | 1 | 0.021 / 0.021 | 0.086 / 0.094 | 0.064 / 0.200 | 0.073 / 0.500 | 0.084-0.086 | 0.021-0.021 | met |
| rows-10-narrow | 1 | 0.033 / 0.036 | 0.101 / 0.111 | 0.068 / 0.200 | 0.075 / 0.500 | 0.098-0.103 | 0.033-0.034 | met |
| rows-100-narrow | 1 | 0.156 / 0.156 | 0.217 / 0.239 | 0.061 / 0.200 | 0.083 / 0.500 | 0.217-0.233 | 0.141-0.156 | met |
| rows-1-wide | 1 | 0.055 / 0.055 | 0.170 / 0.186 | 0.115 / 0.200 | 0.132 / 0.500 | 0.167-0.172 | 0.049-0.055 | met |
| rows-10-wide | 1 | 0.125 / 0.128 | 0.233 / 0.256 | 0.108 / 0.200 | 0.128 / 0.500 | 0.233-0.239 | 0.116-0.128 | met |
| rows-100-wide | 1 | 0.786 / 0.857 | 0.833 / 0.833 | 0.048 / 0.200 | -0.024 / 0.500 | 0.769-0.833 | 0.769-0.786 | met |
| nullable | 1 | 0.051 / 0.051 | 0.116 / 0.128 | 0.066 / 0.200 | 0.077 / 0.500 | 0.116-0.125 | 0.051-0.051 | met |
| left-join | 1 | 0.063 / 0.069 | 0.147 / 0.162 | 0.085 / 0.200 | 0.093 / 0.500 | 0.147-0.156 | 0.063-0.066 | met |
| aggregate | 1 | 0.037 / 0.037 | 0.139 / 0.153 | 0.102 / 0.200 | 0.116 / 0.500 | 0.132-0.141 | 0.035-0.037 | met |
| raw-condition | 1 | 0.125 / 0.138 | 0.217 / 0.233 | 0.092 / 0.200 | 0.095 / 0.500 | 0.209-0.220 | 0.125-0.128 | met |
| keyset | 1 | 0.086 / 0.093 | 0.156 / 0.172 | 0.071 / 0.200 | 0.078 / 0.500 | 0.152-0.156 | 0.084-0.086 | met |
| keyset-bounded | 1 | 0.051 / 0.051 | 0.156 / 0.172 | 0.105 / 0.200 | 0.121 / 0.500 | 0.152-0.156 | 0.047-0.051 | met |
| derived-count | 1 | 0.074 / 0.082 | 0.217 / 0.239 | 0.143 / 0.200 | 0.158 / 0.500 | 0.209-0.220 | 0.070-0.074 | met |
| cross-join | 1 | 0.093 / 0.103 | 0.185 / 0.204 | 0.092 / 0.200 | 0.101 / 0.500 | 0.185-0.186 | 0.091-0.093 | met |
| partial-index | 1 | 0.033 / 0.033 | 0.116 / 0.128 | 0.083 / 0.200 | 0.095 / 0.500 | 0.116-0.125 | 0.031-0.033 | met |
| insert | 1 | 0.055 / 0.066 | 0.109 / 0.128 | 0.054 / 0.200 | 0.062 / 0.500 | 0.100-0.109 | 0.053-0.056 | met |
| update | 1 | 0.023 / 0.026 | 0.063 / 0.073 | 0.039 / 0.200 | 0.047 / 0.500 | 0.060-0.066 | 0.023-0.024 | met |
| delete | 1 | 0.021 / 0.026 | 0.051 / 0.056 | 0.029 / 0.200 | 0.030 / 0.500 | 0.047-0.051 | 0.021-0.023 | met |
| bulk-insert-json | 1 | 0.204 / 0.240 | 0.714 / 0.786 | 0.511 / 0.200 | 0.546 / 0.500 | 0.688-0.714 | 0.188-0.204 | missed p50, p95 |
| json-rows-insert | 1 | 0.239 / 0.261 | 0.367 / 0.400 | 0.128 / 0.200 | 0.139 / 0.500 | 0.360-0.370 | 0.233-0.239 | met |
| json-rows-update | 1 | 0.344 / 0.375 | 0.455 / 0.522 | 0.111 / 0.200 | 0.147 / 0.500 | 0.429-0.478 | 0.333-0.364 | met |
| transaction | 2 | 0.078 / 0.089 | 0.170 / 0.200 | 0.091 / 0.200 | 0.111 / 0.500 | 0.164-0.175 | 0.063-0.084 | met |
| record-create | 1 | 0.070 / 0.081 | 0.093 / 0.103 | 0.024 / 0.200 | 0.022 / 0.500 | 0.084-0.103 | 0.068-0.074 | met |
| record-update | 2 | 0.063 / 0.073 | 0.082 / 0.093 | 0.020 / 0.200 | 0.021 / 0.500 | 0.078-0.084 | 0.060-0.066 | met |
| record-save | 1 | 0.035 / 0.039 | 0.055 / 0.060 | 0.019 / 0.200 | 0.021 / 0.500 | 0.053-0.056 | 0.035-0.039 | met |
| record-sql-read | 1 | 0.109 / 0.120 | 0.141 / 0.153 | 0.032 / 0.200 | 0.033 / 0.500 | 0.139-0.147 | 0.109-0.116 | met |
| dbx-exp | 1 | 0.101 / 0.111 | 0.125 / 0.125 | 0.024 / 0.200 | 0.014 / 0.500 | 0.125-0.125 | 0.101-0.103 | met |
| detail | 1 | 0.039 / 0.039 | 0.116 / 0.128 | 0.077 / 0.200 | 0.089 / 0.500 | 0.116-0.125 | 0.037-0.039 | met |
| views-2 | 2 | 0.059 / 0.064 | 0.200 / 0.220 | 0.142 / 0.200 | 0.156 / 0.500 | 0.200-0.204 | 0.056-0.059 | met |
| views-100 | 2 | 0.625 / 0.625 | 0.909 / 1.000 | 0.284 / 0.200 | 0.375 / 0.500 | 0.909-0.909 | 0.588-0.625 | missed p50 |
| verify | 2 | 0.043 / 0.047 | 0.170 / 0.172 | 0.127 / 0.200 | 0.125 / 0.500 | 0.156-0.172 | 0.042-0.043 | met |
| asset-patch | 2 | 0.051 / 0.061 | 0.156 / 0.172 | 0.105 / 0.200 | 0.111 / 0.500 | 0.147-0.156 | 0.049-0.051 | met |
| claim | 2 | 0.051 / 0.056 | 0.156 / 0.188 | 0.105 / 0.200 | 0.132 / 0.500 | 0.152-0.167 | 0.049-0.052 | met |

Missed: bulk-insert-json (p50, p95), views-100 (p50).

#### Against post-D1, small scale

A change counts when it exceeds the larger trial range (relative) of the two cells.

| fixture | regression path | post-D1 p50 (trial range) | final p50 (trial range) | change vs post-D1 | verdict |
|---|---|---:|---:|---:|---|
| pk |  | 0.125 (5.3 %) | 0.077 (1.6 %) | -38.5 % | faster |
| pk-vary |  | 0.125 (5.3 %) | 0.078 (6.5 %) | -37.5 % | faster |
| shape-vary |  | 0.125 (9.3 %) | 0.078 (0.0 %) | -37.5 % | faster |
| in-1 |  | 0.139 (5.3 %) | 0.086 (0.5 %) | -38.4 % | faster |
| in-2 |  | 0.141 (12.4 %) | 0.093 (0.5 %) | -33.5 % | faster |
| in-20 |  | 0.217 (7.0 %) | 0.170 (3.1 %) | -22.0 % | faster |
| in-100 |  | 0.529 (9.3 %) | 0.500 (0.0 %) | -5.6 % | within noise |
| rows-1-narrow |  | 0.152 (5.4 %) | 0.086 (1.6 %) | -43.9 % | faster |
| rows-10-narrow |  | 0.170 (1.4 %) | 0.101 (5.0 %) | -40.4 % | faster |
| rows-100-narrow |  | 0.294 (4.3 %) | 0.217 (7.0 %) | -26.1 % | faster |
| rows-1-wide |  | 0.250 (7.0 %) | 0.170 (3.1 %) | -32.2 % | faster |
| rows-10-wide |  | 0.313 (0.0 %) | 0.233 (2.8 %) | -25.6 % | faster |
| rows-100-wide |  | 0.909 (7.8 %) | 0.833 (7.7 %) | -8.3 % | faster |
| nullable |  | 0.170 (11.6 %) | 0.116 (7.5 %) | -31.4 % | faster |
| left-join |  | 0.217 (3.7 %) | 0.147 (6.3 %) | -32.3 % | faster |
| aggregate |  | 0.200 (8.7 %) | 0.139 (6.5 %) | -30.6 % | faster |
| raw-condition |  | 0.278 (6.0 %) | 0.217 (4.9 %) | -21.7 % | faster |
| keyset |  | 0.250 (7.6 %) | 0.156 (2.4 %) | -37.5 % | faster |
| partial-index |  | 0.185 (2.8 %) | 0.116 (7.5 %) | -37.2 % | faster |
| insert | yes | 0.116 (12.8 %) | 0.109 (8.0 %) | -6.5 % | within noise |
| update | yes | 0.077 (8.7 %) | 0.063 (9.6 %) | -18.7 % | faster |
| delete |  | 0.059 (9.4 %) | 0.051 (9.3 %) | -13.2 % | faster |
| bulk-insert-json | yes | 0.643 (6.5 %) | 0.714 (3.8 %) | +11.1 % | slower |
| transaction |  | 0.186 (5.9 %) | 0.170 (6.6 %) | -9.1 % | faster |
| record-create |  | 0.132 (11.4 %) | 0.093 (19.8 %) | -29.0 % | faster |
| record-update |  | 0.078 (9.5 %) | 0.082 (7.3 %) | +5.0 % | within noise |
| detail | yes | 0.185 (0.0 %) | 0.116 (7.5 %) | -37.2 % | faster |
| views-2 | yes | 0.313 (6.7 %) | 0.200 (1.8 %) | -36.0 % | faster |
| views-100 | yes | 1.000 (10.0 %) | 0.909 (0.0 %) | -9.1 % | within noise |
| verify | yes | 0.250 (5.3 %) | 0.170 (9.2 %) | -32.2 % | faster |
| asset-patch | yes | 0.200 (8.7 %) | 0.156 (5.6 %) | -21.9 % | faster |
| claim | yes | 0.206 (9.7 %) | 0.156 (9.1 %) | -24.1 % | faster |

Slower than post-D1 beyond noise: bulk-insert-json.

#### Budget, large scale

| fixture | stmts | vanilla-plain p50 / p95 | worktree p50 / p95 | p50 overhead / budget | p95 overhead / budget | worktree p50 trial range | vanilla-plain p50 trial range | budget |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| pk | 1 | 0.021 / 0.021 | 0.078 / 0.086 | 0.057 / 0.200 | 0.064 / 0.500 | 0.077-0.078 | 0.021-0.021 | met |
| pk-vary | 1 | 0.021 / 0.024 | 0.078 / 0.086 | 0.057 / 0.200 | 0.062 / 0.500 | 0.077-0.087 | 0.016-0.021 | met |
| shape-vary | 1 | 0.019 / 0.021 | 0.078 / 0.082 | 0.059 / 0.200 | 0.060 / 0.500 | 0.074-0.078 | 0.019-0.019 | met |
| in-1 | 1 | 0.021 / 0.024 | 0.086 / 0.094 | 0.064 / 0.200 | 0.070 / 0.500 | 0.084-0.086 | 0.021-0.021 | met |
| in-2 | 1 | 0.027 / 0.030 | 0.091 / 0.101 | 0.064 / 0.200 | 0.071 / 0.500 | 0.091-0.093 | 0.027-0.027 | met |
| in-20 | 1 | 0.093 / 0.103 | 0.167 / 0.185 | 0.073 / 0.200 | 0.082 / 0.500 | 0.167-0.172 | 0.093-0.094 | met |
| in-100 | 1 | 0.367 / 0.370 | 0.526 / 0.550 | 0.160 / 0.200 | 0.180 / 0.500 | 0.500-0.526 | 0.367-0.370 | met |
| rows-1-narrow | 1 | 0.021 / 0.021 | 0.084 / 0.093 | 0.063 / 0.200 | 0.072 / 0.500 | 0.084-0.086 | 0.021-0.021 | met |
| rows-10-narrow | 1 | 0.033 / 0.036 | 0.101 / 0.111 | 0.068 / 0.200 | 0.075 / 0.500 | 0.101-0.103 | 0.033-0.035 | met |
| rows-100-narrow | 1 | 0.156 / 0.156 | 0.233 / 0.256 | 0.076 / 0.200 | 0.100 / 0.500 | 0.217-0.233 | 0.147-0.156 | met |
| rows-1-wide | 1 | 0.051 / 0.056 | 0.170 / 0.186 | 0.119 / 0.200 | 0.131 / 0.500 | 0.170-0.172 | 0.051-0.055 | met |
| rows-10-wide | 1 | 0.125 / 0.125 | 0.233 / 0.256 | 0.108 / 0.200 | 0.131 / 0.500 | 0.233-0.233 | 0.116-0.125 | met |
| rows-100-wide | 1 | 0.769 / 0.846 | 0.833 / 0.833 | 0.064 / 0.200 | -0.013 / 0.500 | 0.769-0.833 | 0.769-0.786 | met |
| nullable | 1 | 0.051 / 0.056 | 0.125 / 0.138 | 0.074 / 0.200 | 0.082 / 0.500 | 0.116-0.125 | 0.051-0.051 | met |
| left-join | 1 | 0.066 / 0.073 | 0.156 / 0.172 | 0.090 / 0.200 | 0.099 / 0.500 | 0.156-0.156 | 0.066-0.066 | met |
| aggregate | 1 | 0.039 / 0.039 | 0.133 / 0.153 | 0.094 / 0.200 | 0.114 / 0.500 | 0.132-0.141 | 0.031-0.039 | met |
| raw-condition | 1 | 0.125 / 0.138 | 0.217 / 0.217 | 0.092 / 0.200 | 0.080 / 0.500 | 0.217-0.220 | 0.125-0.128 | met |
| keyset | 1 | 0.733 / 0.800 | 0.156 / 0.172 | -0.577 / 0.200 | -0.628 / 0.500 | 0.148-0.156 | 0.714-0.733 | met |
| keyset-bounded | 1 | 0.051 / 0.051 | 0.156 / 0.172 | 0.105 / 0.200 | 0.120 / 0.500 | 0.156-0.156 | 0.051-0.051 | met |
| derived-count | 1 | 0.078 / 0.078 | 0.217 / 0.239 | 0.139 / 0.200 | 0.161 / 0.500 | 0.209-0.220 | 0.074-0.078 | met |
| cross-join | 1 | 0.101 / 0.111 | 0.185 / 0.204 | 0.084 / 0.200 | 0.093 / 0.500 | 0.185-0.200 | 0.098-0.111 | met |
| partial-index | 1 | 0.033 / 0.036 | 0.116 / 0.128 | 0.083 / 0.200 | 0.092 / 0.500 | 0.116-0.125 | 0.033-0.034 | met |
| insert | 1 | 0.039 / 0.043 | 0.094 / 0.103 | 0.055 / 0.200 | 0.060 / 0.500 | 0.091-0.094 | 0.037-0.039 | met |
| update | 1 | 0.030 / 0.043 | 0.063 / 0.098 | 0.032 / 0.200 | 0.056 / 0.500 | 0.054-0.068 | 0.016-0.033 | met |
| delete | 1 | 0.023 / 0.026 | 0.051 / 0.060 | 0.028 / 0.200 | 0.034 / 0.500 | 0.049-0.055 | 0.023-0.026 | met |
| bulk-insert-json | 1 | 0.196 / 0.239 | 0.714 / 0.800 | 0.519 / 0.200 | 0.561 / 0.500 | 0.688-0.750 | 0.185-0.204 | missed p50, p95 |
| json-rows-insert | 1 | 0.237 / 0.263 | 0.367 / 0.400 | 0.130 / 0.200 | 0.137 / 0.500 | 0.333-0.370 | 0.200-0.237 | met |
| json-rows-update | 1 | 0.500 / 0.632 | 0.500 / 1.000 | 0.000 / 0.200 | 0.368 / 0.500 | 0.500-0.643 | 0.400-0.526 | met |
| transaction | 2 | 0.103 / 0.140 | 0.175 / 0.382 | 0.072 / 0.200 | 0.243 / 0.500 | 0.170-0.200 | 0.069-0.121 | met |
| record-create | 1 | 0.047 / 0.047 | 0.060 / 0.071 | 0.013 / 0.200 | 0.024 / 0.500 | 0.060-0.063 | 0.042-0.047 | met |
| record-update | 2 | 0.064 / 0.070 | 0.082 / 0.094 | 0.018 / 0.200 | 0.024 / 0.500 | 0.078-0.086 | 0.063-0.066 | met |
| record-save | 1 | 0.039 / 0.043 | 0.056 / 0.064 | 0.017 / 0.200 | 0.021 / 0.500 | 0.055-0.060 | 0.035-0.039 | met |
| record-sql-read | 1 | 0.116 / 0.125 | 0.148 / 0.152 | 0.032 / 0.200 | 0.027 / 0.500 | 0.141-0.152 | 0.111-0.120 | met |
| dbx-exp | 1 | 0.093 / 0.103 | 0.116 / 0.116 | 0.023 / 0.200 | 0.013 / 0.500 | 0.116-0.116 | 0.091-0.093 | met |
| detail | 1 | 0.039 / 0.043 | 0.116 / 0.128 | 0.077 / 0.200 | 0.085 / 0.500 | 0.116-0.125 | 0.039-0.039 | met |
| views-2 | 2 | 0.063 / 0.064 | 0.200 / 0.220 | 0.138 / 0.200 | 0.156 / 0.500 | 0.200-0.210 | 0.059-0.065 | met |
| views-100 | 2 | 0.625 / 0.688 | 0.917 / 1.000 | 0.292 / 0.200 | 0.313 / 0.500 | 0.909-1.000 | 0.625-0.667 | missed p50 |
| verify | 2 | 0.047 / 0.047 | 0.167 / 0.186 | 0.120 / 0.200 | 0.140 / 0.500 | 0.156-0.170 | 0.043-0.051 | met |
| asset-patch | 2 | 0.056 / 0.076 | 0.154 / 0.231 | 0.098 / 0.200 | 0.154 / 0.500 | 0.148-0.170 | 0.055-0.060 | met |
| claim | 2 | 0.055 / 0.066 | 0.156 / 0.203 | 0.102 / 0.200 | 0.137 / 0.500 | 0.152-0.170 | 0.051-0.056 | met |

Missed: bulk-insert-json (p50, p95), views-100 (p50).

#### Against post-D1, large scale

A change counts when it exceeds the larger trial range (relative) of the two cells.

| fixture | regression path | post-D1 p50 (trial range) | final p50 (trial range) | change vs post-D1 | verdict |
|---|---|---:|---:|---:|---|
| pk |  | 0.125 (5.3 %) | 0.078 (1.5 %) | -37.5 % | faster |
| pk-vary |  | 0.125 (11.1 %) | 0.078 (12.9 %) | -37.5 % | faster |
| shape-vary |  | 0.125 (7.6 %) | 0.078 (5.1 %) | -37.5 % | faster |
| in-1 |  | 0.139 (6.5 %) | 0.086 (1.6 %) | -38.4 % | faster |
| in-2 |  | 0.141 (4.6 %) | 0.091 (2.9 %) | -35.3 % | faster |
| in-20 |  | 0.233 (9.3 %) | 0.167 (3.1 %) | -28.3 % | faster |
| in-100 |  | 0.556 (8.0 %) | 0.526 (5.0 %) | -5.3 % | within noise |
| rows-1-narrow |  | 0.156 (0.0 %) | 0.084 (2.1 %) | -46.2 % | faster |
| rows-10-narrow |  | 0.170 (1.4 %) | 0.101 (1.8 %) | -40.4 % | faster |
| rows-100-narrow |  | 0.281 (11.1 %) | 0.233 (6.5 %) | -17.3 % | faster |
| rows-1-wide |  | 0.237 (7.3 %) | 0.170 (1.4 %) | -28.4 % | faster |
| rows-10-wide |  | 0.313 (10.0 %) | 0.233 (0.0 %) | -25.6 % | faster |
| rows-100-wide |  | 0.833 (10.0 %) | 0.833 (7.7 %) | 0.0 % | within noise |
| nullable |  | 0.170 (1.4 %) | 0.125 (7.0 %) | -26.3 % | faster |
| left-join |  | 0.217 (7.0 %) | 0.156 (0.0 %) | -28.1 % | faster |
| aggregate |  | 0.217 (10.2 %) | 0.133 (6.2 %) | -38.7 % | faster |
| raw-condition |  | 0.281 (5.8 %) | 0.217 (1.2 %) | -22.7 % | faster |
| keyset |  | 0.917 (0.8 %) | 0.156 (5.3 %) | -82.9 % | faster |
| partial-index |  | 0.185 (3.5 %) | 0.116 (7.5 %) | -37.2 % | faster |
| insert | yes | 0.094 (10.7 %) | 0.094 (3.3 %) | 0.0 % | within noise |
| update | yes | 0.078 (20.0 %) | 0.063 (22.2 %) | -20.0 % | within noise |
| delete |  | 0.055 (17.2 %) | 0.051 (10.7 %) | -5.9 % | within noise |
| bulk-insert-json | yes | 0.667 (6.3 %) | 0.714 (8.8 %) | +7.1 % | within noise |
| transaction |  | 0.184 (14.1 %) | 0.175 (17.4 %) | -5.0 % | within noise |
| record-create |  | 0.105 (7.3 %) | 0.060 (4.8 %) | -42.9 % | faster |
| record-update |  | 0.084 (9.3 %) | 0.082 (9.0 %) | -2.5 % | within noise |
| detail | yes | 0.185 (6.2 %) | 0.116 (7.5 %) | -37.2 % | faster |
| views-2 | yes | 0.323 (6.5 %) | 0.200 (5.3 %) | -38.0 % | faster |
| views-100 | yes | 1.100 (1.0 %) | 0.917 (9.9 %) | -16.7 % | faster |
| verify | yes | 0.261 (8.9 %) | 0.167 (7.9 %) | -36.1 % | faster |
| asset-patch | yes | 0.200 (11.6 %) | 0.154 (13.9 %) | -23.1 % | faster |
| claim | yes | 0.217 (18.7 %) | 0.156 (10.9 %) | -28.1 % | faster |

Slower than post-D1 beyond noise: none.

#### Cold (first request after a fresh small-scale start, median of the trials)

| fixture | variant | final HTTP / require / first op | post-D1 HTTP / require / first op | second request re-evaluated |
|---|---|---:|---:|---:|
| pk | 0.1.0 | 8.368 / 7.000 / 0.000 | - | 0/5 |
| pk | worktree | 4.714 / 3.000 / 0.000 | 8.449 / 7.000 / 0.000 | 0/5 |
| pk | vanilla-native | 2.523 / 1.000 / 0.000 | 2.451 / 1.000 / 0.000 | 0/5 |
| pk | vanilla-plain | 2.408 / 1.000 / 0.000 | 2.430 / 1.000 / 0.000 | 0/5 |
| views-100 | 0.1.0 | 9.465 / 7.000 / 1.000 | - | 0/5 |
| views-100 | worktree | 5.601 / 3.000 / 2.000 | 9.366 / 7.000 / 1.000 | 0/5 |
| views-100 | vanilla-native | 3.240 / 1.000 / 1.000 | 3.043 / 1.000 / 0.000 | 0/5 |
| views-100 | vanilla-plain | 3.270 / 1.000 / 1.000 | 3.290 / 1.000 / 1.000 | 0/5 |

<!-- report:end -->

### Reading the final run

Superseded by `final-v2` below, which also attributes the `bulk-insert-json` slowdown described here as unknown.

- Budget: 38 of 40 equal-result query shapes meet both budgets at each scale. The PK lookup costs 0.077 ms against 0.021 ms
  for `vanilla-plain` (0.125 ms post-D1, 0.125 ms in 0.1.0). Every regression-path analogue except `bulk-insert-json` is faster
  than post-D1 or within noise of it (detail -37 %, views-2 -36 to -38 %, verify -32 to -36 %, asset-patch -22 to -23 %, claim -24 to
  -28 %, update -19 % at the small scale and within its 22 % trial range at the large scale; `insert` -6.5 % and 0 % and `delete`
  -13 % and -6 %, within noise at the stated trial ranges), and `views-100` is -9 % (small, within noise) and -17 % (large).
  Write cells come from the per-operation reset re-measurement (see "Re-measurement under the per-operation reset protocol").
- Missed, with measurements and remaining cause:
  - `views-100` (p50 only; p95 met): 0.909-0.917 ms against 0.625 ms, overhead 0.284-0.292 ms over the 0.200 ms budget. Stage cells
    (small): DSL chain 0.246 ms and compile 0.117 ms for the two 100-id IN lists (200 bound values), prebuilt fetch 0.625 ms against
    0.400 ms native execute. The remaining cost is per-value: each IN element is a frozen value node, a bound parameter name and a
    rendered placeholder. perf2-compile (loop rendering) gave no gain over its `before`. Open: no candidate attributed to per-value
    IN cost was measured.
  - `bulk-insert-json` (p50 and p95): 0.714 ms against 0.196-0.204 ms, overhead 0.511 ms (small) and 0.519 ms (large) over the 0.200 ms
    budget for 20 rows x 7 columns (140 bound values). 0.1.0 measured 0.625 ms in the baseline and 0.667 ms in this run, and
    post-D1 0.643 ms (small) and 0.667 ms (large), so the final tree is slower than post-D1 by +11 % at the small scale
    (beyond the 6.5 % trial range, marked slower) and +7 % at the large scale (within noise). A five-trial A/B of the post-D1
    snapshot, 0.1.0 and the final tree (`results/probe-bulk-insert.json`, a busier machine: every cell is slower) repeats the
    direction: 0.667 / 0.688 / 0.769 ms small and 0.733 / 0.733 / 0.833 ms large. The same fixture on the candidate chain
    (`perf1-wrap.rerun.json`, post-D1 against the code after perf1-wrap and perf1-fetch) shows no slowdown (-3.0 %), so the
    cause lies in a later change (perf4-path, perf5-bind or a feature of this work) and is not attributed. The single-row `insert`
    stages (chain 0.033 ms, compile 0.014 ms) do not explain 0.5 ms; the per-cell cost of `values()` (row key checks, a value
    node and a parameter per cell) is not split by a stage cell. Open: a repeatable slowdown of about 10 % on this path with an
    unknown cause. The documented bulk alternative `json-rows-insert` (one binding) costs 0.367 ms against 0.239 ms by hand and
    meets the budget.
- New APIs: `record-save` 0.055 ms against 0.035 ms (`vanilla-plain`); `record-create` 0.094 ms against 0.125 ms in 0.1.0 (one
  statement fewer); `record-sql-read` 0.141 ms against 0.109 ms; `dbx-exp` within 0.024 ms of the hand-written native query;
  `json-rows-update` 0.455 ms against 0.344 ms (small; 0.500 ms each at the large scale); `derived-count` and `cross-join` 0.09-0.14 ms over vanilla. All meet the budget.
- Stages (small): `schema-declare` 0.2 ms (2.0 ms in 0.1.0), `createDbx` 0.004 ms (0.008 ms in 0.1.0), `createRecords` 0.003 ms.
  Adapter creation was left as is: it is under 6 % of the PK lookup.
- Cold: the first request in a fresh runtime spends 3 ms in `require` for the working-tree bundle (7 ms for 0.1.0 and post-D1,
  1 ms for vanilla), and no second request re-evaluated a bundle (0/5). Large results (`rows-100-wide`, `in-100`, `views-100`)
  show no new regression against post-D1. Memory is not measured: the JSVM exposes no heap counters to hooks.
- Statement counts and plans equal the hand-written queries for every compared fixture (spec); the PK lookup runs one statement in
  every variant.

## final-v2 (timing protocol 2)

This run supersedes `final` for budgets and regressions. The sections above keep the numbers of timing protocol 1 as history.
Protocol 2 differs in these points (see `README.md` for how it works):

- The clock is PocketBase's `DateTime.time().unixMicro()` instead of a millisecond clock, so single operations can be timed.
- Write resets run outside the timed interval and are reported in their own column.
- Percentiles of batch means and of individual executions are reported separately. A batch mean averages several operations
  and hides single slow ones, so its p95 is not a request p95.
- Trials wait for a load average below `--max-load`, and a trial in which `vanilla-plain` itself runs more than 1.25x its
  fastest trial is measured again. A first attempt without this guard was discarded: in 2 of its 10 trials the hand-written
  queries took about twice as long.
- `bulk-insert-bind` and `json-rows-insert-7` write the same 20 x 7 cells in every variant, with the same number of bindings
  as the hand-written query they are compared with. In `bulk-insert-json` pb-query binds 140 values and the hand-written query binds one
  JSON text, so its overhead also contains that difference.

### Reading final-v2

- Budget (batch means): 40 of 43 query shapes meet both budgets at each scale. The misses, against 0.200 ms p50 and 0.500 ms p95:

  | fixture | p50 overhead small / large | p95 overhead small / large |
  | --- | --- | --- |
  | `views-100` | 0.311 / 0.254 | 0.568 / 0.094 |
  | `bulk-insert-json` (unequal bindings) | 0.401 / 0.377 | 0.464 / 0.464 |
  | `bulk-insert-bind` (equal bindings) | 0.346 / 0.302 | 0.427 / 0.341 |

- Individual executions: p95 is over the 0.500 ms budget for `views-100`, `bulk-insert-json` and `bulk-insert-bind` at both
  scales, for `views-2` at the small scale (0.571) and for `in-100` at the large scale (0.553). Batch means do not show the last two.
- The bulk insert regression is gone. Against post-D1 in the same trials `bulk-insert-json` is -17 % (small) and -15 % (large) and
  `bulk-insert-bind` is -14 % and -16 %, and every trial of both was faster. Some of these rows read "within noise" because the
  rule compares the gain with the spread between trials, not with the paired differences.
- `values()` against `jsonRows()` on the same 20 x 7 cells: `bulk-insert-bind` takes 0.577 / 0.543 ms and `json-rows-insert-7`
  0.396 / 0.397 ms. The `jsonRows()` form is 0.151 / 0.163 ms over its hand-written query and meets both budgets.

### Cause of the bulk insert regression

`final` recorded `bulk-insert-json` as 11 % slower than post-D1 with an unknown cause. `results/bulk-confirm.json` (10 paired trials,
small scale) measured the snapshots between the two, median difference per trial against post-D1:

| tree | `bulk-insert-json` | `bulk-insert-bind` | `bulk-insert-bind~chain` |
| --- | --- | --- | --- |
| U05 | -2.0 % | -0.8 % | -0.2 % |
| U06 | +10.3 % | +10.8 % | +17.4 % |
| before this fix | +11.5 % | +12.6 % | +15.6 % |
| `index`: index loop in `checkedEntries()` | +2.5 % | +1.2 % | +1.2 % |
| `order` (adopted): also compares the column order per cell | -7.6 % | -9.1 % | -12.8 % |

The slowdown enters with U06 and lies in building the chain, where `checkedEntries()` created a second array and a tuple per cell. SQL text,
bindings, validation errors and immutability are unchanged (`pb-query/tests/sql-write.test.ts`). `results/fixed-cost.json` (10 trials)
then measured the compile changes (constant parameter names, no destructuring per cell): `bulk-insert-bind` -7.8 %, `insert` -5.7 %.

### Candidates for `views-100`

`views-100` runs two queries, so its overhead contains the fixed cost of two chains and two fetches: `views-2` is the same pair of
queries with 2 ids and already costs 0.171 / 0.164 ms over vanilla. The stage cells at the large scale show where the time went:

| stage | post-D1 | final-v2 |
| --- | --- | --- |
| ids only (`~ids`, input of every variant) | 0.044 | 0.048 |
| ids and both IN conditions (`~in`) | 0.188 | 0.091 |
| ids, adapter and both chains (`~chain`) | 0.390 | 0.174 |
| the above and both compiles (`~compile`) | 0.496 | 0.272 |

| candidate | decision | evidence |
| --- | --- | --- |
| IN keeps the values and builds the public value nodes on first access | adopted | `views-attribution.json`: p50 0.907 to 0.827 ms |
| native copy of the IN values, smaller row plan and compiler path | adopted | `views-attribution-3.json`: p50 0.960 to 0.781 ms |
| constant parameter names and placeholders | adopted | within noise on `views-100` (-2.8 %); gains on the insert fixtures above |
| separate IN rendering in the compiler (`in-compile`, `in-both`) | not adopted | no gain over `before` or over the first candidate |
| no regular expression per output key (`keys`) | not adopted | no gain over the first candidate |
| row conversion without callbacks (`loop`) | not adopted | `views-loop.json`: median -3.0 %, trials from -20 % to +5 %; `rows-100-wide` +2.8 % |

Open: `views-100` is 25 % (small) and 22 % (large) faster than post-D1 but stays over the p50 budget. The budget is unchanged. What
remains is spread over the fixed cost of two queries and binding 200 values; no measured candidate removes enough of it.

### perf4-path measured again

`results/perf4-recheck.json` (10 paired trials, protocol 2, small scale) compares the code before and after perf4-path. Most reads are 2 to 8 %
faster (`pk` -4.9 %, `pk-vary` -6.4 %, `detail` -6.6 %, `rows-1-wide` -8.4 %, `pk~prebuilt` -9.6 %). `claim` (+2.0 %) and
`partial-index` (+1.3 %) gain nothing. The adoption stands, with a small effect.

<!-- paired-report:begin (generated by npm run report -w tests/perf; do not edit) -->

Generated from `results/final-v2.json` (created 2026-12-10T08:24:17.050Z, protocol 2, 5 paired trials of 200 samples of about
5 ms, clock reading 2 us). Times are ms per operation in the JSVM. In the budget and regression tables p50/p95 are percentiles
of batch means; the individual-execution table holds percentiles of single operations.
Trials repeated because vanilla-plain itself was slowed by the machine: small 3 (1.3314x), small 4 (1.4153x).

#### Budget, small scale (batch means)

| fixture | stmts | vanilla-plain p50 / p95 | worktree p50 / p95 | p50 overhead / budget | p95 overhead / budget | worktree p50 trial range | vanilla-plain p50 trial range | budget |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| pk | 1 | 0.021 / 0.026 | 0.091 / 0.100 | 0.070 / 0.200 | 0.075 / 0.500 | 0.086-0.104 | 0.020-0.022 | met |
| pk-vary | 1 | 0.021 / 0.026 | 0.092 / 0.105 | 0.071 / 0.200 | 0.079 / 0.500 | 0.087-0.094 | 0.021-0.021 | met |
| shape-vary | 1 | 0.020 / 0.025 | 0.086 / 0.093 | 0.066 / 0.200 | 0.068 / 0.500 | 0.082-0.092 | 0.019-0.020 | met |
| in-1 | 1 | 0.021 / 0.026 | 0.101 / 0.112 | 0.081 / 0.200 | 0.086 / 0.500 | 0.094-0.105 | 0.020-0.022 | met |
| in-2 | 1 | 0.027 / 0.033 | 0.110 / 0.122 | 0.082 / 0.200 | 0.089 / 0.500 | 0.100-0.112 | 0.026-0.028 | met |
| in-20 | 1 | 0.090 / 0.109 | 0.174 / 0.217 | 0.084 / 0.200 | 0.108 / 0.500 | 0.168-0.193 | 0.084-0.094 | met |
| in-100 | 1 | 0.356 / 0.434 | 0.469 / 0.556 | 0.113 / 0.200 | 0.121 / 0.500 | 0.441-0.525 | 0.323-0.368 | met |
| rows-1-narrow | 1 | 0.021 / 0.026 | 0.102 / 0.111 | 0.081 / 0.200 | 0.085 / 0.500 | 0.093-0.104 | 0.020-0.022 | met |
| rows-10-narrow | 1 | 0.034 / 0.044 | 0.118 / 0.129 | 0.084 / 0.200 | 0.085 / 0.500 | 0.106-0.120 | 0.032-0.035 | met |
| rows-100-narrow | 1 | 0.153 / 0.193 | 0.269 / 0.289 | 0.115 / 0.200 | 0.096 / 0.500 | 0.238-0.277 | 0.139-0.156 | met |
| rows-1-wide | 1 | 0.053 / 0.068 | 0.190 / 0.232 | 0.137 / 0.200 | 0.164 / 0.500 | 0.189-0.212 | 0.049-0.054 | met |
| rows-10-wide | 1 | 0.127 / 0.158 | 0.251 / 0.302 | 0.124 / 0.200 | 0.143 / 0.500 | 0.248-0.257 | 0.115-0.134 | met |
| rows-100-wide | 1 | 0.824 / 1.017 | 0.850 / 1.043 | 0.026 / 0.200 | 0.026 / 0.500 | 0.799-0.936 | 0.750-0.844 | met |
| nullable | 1 | 0.051 / 0.063 | 0.131 / 0.154 | 0.080 / 0.200 | 0.091 / 0.500 | 0.125-0.138 | 0.048-0.053 | met |
| left-join | 1 | 0.068 / 0.087 | 0.166 / 0.209 | 0.098 / 0.200 | 0.122 / 0.500 | 0.153-0.177 | 0.062-0.068 | met |
| aggregate | 1 | 0.038 / 0.046 | 0.149 / 0.209 | 0.112 / 0.200 | 0.163 / 0.500 | 0.138-0.186 | 0.035-0.039 | met |
| raw-condition | 1 | 0.135 / 0.158 | 0.226 / 0.277 | 0.091 / 0.200 | 0.119 / 0.500 | 0.207-0.236 | 0.123-0.136 | met |
| keyset | 1 | 0.094 / 0.122 | 0.181 / 0.202 | 0.087 / 0.200 | 0.080 / 0.500 | 0.164-0.198 | 0.081-0.104 | met |
| keyset-bounded | 1 | 0.051 / 0.066 | 0.183 / 0.211 | 0.132 / 0.200 | 0.145 / 0.500 | 0.164-0.200 | 0.046-0.054 | met |
| derived-count | 1 | 0.079 / 0.097 | 0.218 / 0.282 | 0.139 / 0.200 | 0.185 / 0.500 | 0.212-0.246 | 0.071-0.082 | met |
| cross-join | 1 | 0.098 / 0.119 | 0.194 / 0.227 | 0.096 / 0.200 | 0.108 / 0.500 | 0.176-0.222 | 0.090-0.099 | met |
| partial-index | 1 | 0.034 / 0.042 | 0.135 / 0.156 | 0.101 / 0.200 | 0.114 / 0.500 | 0.127-0.156 | 0.031-0.035 | met |
| insert | 1 | 0.037 / 0.042 | 0.090 / 0.123 | 0.053 / 0.200 | 0.081 / 0.500 | 0.077-0.092 | 0.034-0.039 | met |
| update | 1 | 0.020 / 0.025 | 0.058 / 0.075 | 0.038 / 0.200 | 0.050 / 0.500 | 0.055-0.066 | 0.018-0.021 | met |
| delete | 1 | 0.025 / 0.036 | 0.053 / 0.062 | 0.029 / 0.200 | 0.026 / 0.500 | 0.050-0.058 | 0.020-0.026 | met |
| bulk-insert-json | 1 | 0.173 / 0.212 | 0.574 / 0.676 | 0.401 / 0.200 | 0.464 / 0.500 | 0.530-0.594 | 0.157-0.180 | missed p50 |
| bulk-insert-bind | 1 | 0.231 / 0.300 | 0.577 / 0.727 | 0.346 / 0.200 | 0.427 / 0.500 | 0.528-0.606 | 0.223-0.258 | missed p50 |
| json-rows-insert-7 | 1 | 0.245 / 0.318 | 0.396 / 0.472 | 0.151 / 0.200 | 0.155 / 0.500 | 0.387-0.450 | 0.210-0.283 | met |
| json-rows-insert | 1 | 0.203 / 0.277 | 0.339 / 0.463 | 0.136 / 0.200 | 0.186 / 0.500 | 0.310-0.401 | 0.176-0.224 | met |
| json-rows-update | 1 | 0.309 / 0.397 | 0.439 / 0.581 | 0.130 / 0.200 | 0.184 / 0.500 | 0.376-0.456 | 0.275-0.378 | met |
| transaction | 2 | 0.051 / 0.062 | 0.141 / 0.176 | 0.089 / 0.200 | 0.114 / 0.500 | 0.132-0.167 | 0.048-0.060 | met |
| record-create | 1 | 0.049 / 0.062 | 0.074 / 0.087 | 0.026 / 0.200 | 0.025 / 0.500 | 0.067-0.092 | 0.047-0.059 | met |
| record-update | 2 | 0.060 / 0.078 | 0.086 / 0.169 | 0.027 / 0.200 | 0.090 / 0.500 | 0.074-0.116 | 0.055-0.079 | met |
| record-save | 1 | 0.037 / 0.052 | 0.060 / 0.099 | 0.023 / 0.200 | 0.047 / 0.500 | 0.054-0.071 | 0.035-0.046 | met |
| record-sql-read | 1 | 0.123 / 0.151 | 0.203 / 0.275 | 0.081 / 0.200 | 0.124 / 0.500 | 0.196-0.240 | 0.105-0.146 | met |
| dbx-exp | 1 | 0.098 / 0.132 | 0.126 / 0.165 | 0.028 / 0.200 | 0.034 / 0.500 | 0.117-0.168 | 0.093-0.135 | met |
| detail | 1 | 0.041 / 0.057 | 0.138 / 0.185 | 0.096 / 0.200 | 0.128 / 0.500 | 0.134-0.204 | 0.038-0.056 | met |
| views-2 | 2 | 0.068 / 0.089 | 0.239 / 0.343 | 0.171 / 0.200 | 0.254 / 0.500 | 0.206-0.412 | 0.060-0.089 | met |
| views-100 | 2 | 0.646 / 0.854 | 0.957 / 1.421 | 0.311 / 0.200 | 0.568 / 0.500 | 0.861-1.427 | 0.627-0.854 | missed p50, p95 |
| verify | 2 | 0.046 / 0.062 | 0.216 / 0.411 | 0.169 / 0.200 | 0.349 / 0.500 | 0.198-0.271 | 0.045-0.075 | met |
| asset-patch | 2 | 0.058 / 0.107 | 0.180 / 0.318 | 0.122 / 0.200 | 0.211 / 0.500 | 0.171-0.282 | 0.053-0.081 | met |
| claim | 2 | 0.058 / 0.079 | 0.192 / 0.254 | 0.135 / 0.200 | 0.175 / 0.500 | 0.172-0.353 | 0.047-0.073 | met |

Missed: bulk-insert-json (p50), bulk-insert-bind (p50), views-100 (p50, p95).

#### Against post-D1 in the same trials, small scale

A change counts when it exceeds the larger trial range (relative) of the two cells.

| fixture | regression path | post-D1 p50 (trial range) | final p50 (trial range) | change vs post-D1 | verdict |
|---|---|---:|---:|---:|---|
| pk |  | 0.139 (22.6 %) | 0.091 (19.9 %) | -34.6 % | faster |
| pk-vary |  | 0.142 (16.0 %) | 0.092 (8.1 %) | -35.4 % | faster |
| shape-vary |  | 0.136 (10.2 %) | 0.086 (12.5 %) | -37.1 % | faster |
| in-1 |  | 0.143 (12.1 %) | 0.101 (11.1 %) | -29.0 % | faster |
| in-2 |  | 0.166 (21.0 %) | 0.110 (10.5 %) | -33.7 % | faster |
| in-20 |  | 0.252 (12.3 %) | 0.174 (14.4 %) | -30.6 % | faster |
| in-100 |  | 0.577 (14.7 %) | 0.469 (18.0 %) | -18.7 % | faster |
| rows-1-narrow |  | 0.176 (11.4 %) | 0.102 (10.9 %) | -41.8 % | faster |
| rows-10-narrow |  | 0.193 (14.1 %) | 0.118 (12.0 %) | -38.8 % | faster |
| rows-100-narrow |  | 0.340 (13.5 %) | 0.269 (14.5 %) | -21.0 % | faster |
| rows-1-wide |  | 0.276 (16.0 %) | 0.190 (12.3 %) | -31.1 % | faster |
| rows-10-wide |  | 0.319 (18.1 %) | 0.251 (3.6 %) | -21.4 % | faster |
| rows-100-wide |  | 0.919 (9.4 %) | 0.850 (16.1 %) | -7.4 % | within noise |
| nullable |  | 0.198 (11.6 %) | 0.131 (10.2 %) | -33.9 % | faster |
| left-join |  | 0.252 (15.0 %) | 0.166 (14.7 %) | -33.9 % | faster |
| aggregate |  | 0.243 (20.3 %) | 0.149 (31.9 %) | -38.6 % | faster |
| raw-condition |  | 0.297 (12.5 %) | 0.226 (13.0 %) | -23.8 % | faster |
| keyset |  | 0.282 (14.1 %) | 0.181 (19.1 %) | -35.8 % | faster |
| partial-index |  | 0.217 (20.2 %) | 0.135 (21.7 %) | -37.5 % | faster |
| insert | yes | 0.099 (25.7 %) | 0.090 (17.4 %) | -9.0 % | within noise |
| update | yes | 0.076 (15.6 %) | 0.058 (17.5 %) | -24.3 % | faster |
| delete |  | 0.063 (12.8 %) | 0.053 (14.8 %) | -15.8 % | faster |
| bulk-insert-json | yes | 0.688 (13.4 %) | 0.574 (11.2 %) | -16.6 % | faster |
| bulk-insert-bind |  | 0.674 (34.5 %) | 0.577 (13.5 %) | -14.4 % | within noise |
| transaction |  | 0.167 (20.5 %) | 0.141 (25.4 %) | -16.0 % | within noise |
| record-create |  | 0.115 (22.1 %) | 0.074 (33.1 %) | -35.4 % | faster |
| record-update |  | 0.081 (31.4 %) | 0.086 (48.5 %) | +6.8 % | within noise |
| detail | yes | 0.233 (42.7 %) | 0.138 (50.6 %) | -40.9 % | within noise |
| views-2 | yes | 0.439 (39.2 %) | 0.239 (86.1 %) | -45.6 % | within noise |
| views-100 | yes | 1.275 (71.3 %) | 0.957 (59.2 %) | -24.9 % | within noise |
| verify | yes | 0.297 (78.3 %) | 0.216 (33.9 %) | -27.4 % | within noise |
| asset-patch | yes | 0.250 (65.3 %) | 0.180 (61.6 %) | -27.9 % | within noise |
| claim | yes | 0.252 (66.2 %) | 0.192 (94.6 %) | -23.9 % | within noise |

Slower than post-D1 beyond noise: none.

#### Individual executions, small scale

| fixture | vanilla-plain p50 / p95 | 0.1.0 p50 / p95 | post-D1 p50 / p95 | worktree p50 / p95 | p95 overhead / budget | reset per op (excluded) | budget |
|---|---:|---:|---:|---:|---:|---:|---|
| pk | 0.022 / 0.025 | 0.114 / 0.264 | 0.114 / 0.272 | 0.075 / 0.109 | 0.084 / 0.500 | - | met |
| pk-vary | 0.022 / 0.025 | 0.111 / 0.268 | 0.116 / 0.280 | 0.076 / 0.108 | 0.083 / 0.500 | - | met |
| shape-vary | 0.020 / 0.033 | 0.106 / 0.240 | 0.111 / 0.256 | 0.071 / 0.167 | 0.134 / 0.500 | - | met |
| in-1 | 0.022 / 0.030 | 0.124 / 0.292 | 0.125 / 0.299 | 0.085 / 0.210 | 0.180 / 0.500 | - | met |
| in-2 | 0.028 / 0.031 | 0.135 / 0.329 | 0.135 / 0.327 | 0.091 / 0.112 | 0.081 / 0.500 | - | met |
| in-20 | 0.085 / 0.100 | 0.214 / 0.494 | 0.212 / 0.409 | 0.156 / 0.232 | 0.132 / 0.500 | - | met |
| in-100 | 0.355 / 0.398 | 0.545 / 1.219 | 0.548 / 1.114 | 0.441 / 0.887 | 0.489 / 0.500 | - | met |
| rows-1-narrow | 0.022 / 0.035 | 0.144 / 0.354 | 0.144 / 0.337 | 0.087 / 0.140 | 0.105 / 0.500 | - | met |
| rows-10-narrow | 0.035 / 0.037 | 0.158 / 0.421 | 0.156 / 0.392 | 0.100 / 0.204 | 0.167 / 0.500 | - | met |
| rows-100-narrow | 0.150 / 0.178 | 0.288 / 0.646 | 0.282 / 0.683 | 0.224 / 0.466 | 0.288 / 0.500 | - | met |
| rows-1-wide | 0.056 / 0.062 | 0.214 / 0.517 | 0.232 / 0.482 | 0.180 / 0.393 | 0.331 / 0.500 | - | met |
| rows-10-wide | 0.127 / 0.135 | 0.289 / 0.659 | 0.269 / 0.549 | 0.232 / 0.456 | 0.321 / 0.500 | - | met |
| rows-100-wide | 0.825 / 1.278 | 0.871 / 1.788 | 0.873 / 1.770 | 0.817 / 1.737 | 0.459 / 0.500 | - | met |
| nullable | 0.052 / 0.060 | - | 0.167 / 0.415 | 0.117 / 0.158 | 0.098 / 0.500 | - | met |
| left-join | 0.066 / 0.087 | - | 0.205 / 0.455 | 0.145 / 0.226 | 0.139 / 0.500 | - | met |
| aggregate | 0.038 / 0.060 | - | 0.200 / 0.543 | 0.138 / 0.281 | 0.221 / 0.500 | - | met |
| raw-condition | 0.135 / 0.203 | 0.283 / 0.520 | 0.284 / 0.474 | 0.224 / 0.315 | 0.112 / 0.500 | - | met |
| keyset | 0.098 / 0.152 | 0.247 / 0.569 | 0.244 / 0.523 | 0.152 / 0.349 | 0.197 / 0.500 | - | met |
| keyset-bounded | 0.052 / 0.070 | - | - | 0.153 / 0.328 | 0.258 / 0.500 | - | met |
| derived-count | 0.077 / 0.083 | - | - | 0.206 / 0.460 | 0.377 / 0.500 | - | met |
| cross-join | 0.097 / 0.121 | - | - | 0.178 / 0.319 | 0.198 / 0.500 | - | met |
| partial-index | 0.033 / 0.039 | 0.176 / 0.460 | 0.179 / 0.418 | 0.119 / 0.240 | 0.201 / 0.500 | - | met |
| insert | 0.032 / 0.036 | 0.081 / 0.183 | 0.086 / 0.159 | 0.073 / 0.132 | 0.096 / 0.500 | 0.046 | met |
| update | 0.019 / 0.022 | 0.068 / 0.113 | 0.067 / 0.131 | 0.054 / 0.104 | 0.082 / 0.500 | 0.022 | met |
| delete | 0.021 / 0.027 | 0.053 / 0.102 | 0.051 / 0.102 | 0.043 / 0.088 | 0.061 / 0.500 | 0.016 | met |
| bulk-insert-json | 0.152 / 0.275 | 0.570 / 1.290 | 0.579 / 1.345 | 0.495 / 1.126 | 0.851 / 0.500 | 0.067 | missed |
| bulk-insert-bind | 0.205 / 0.362 | 0.536 / 1.277 | 0.578 / 1.312 | 0.482 / 1.193 | 0.831 / 0.500 | 0.069 | missed |
| json-rows-insert-7 | 0.217 / 0.348 | - | - | 0.365 / 0.769 | 0.421 / 0.500 | 0.065 | met |
| json-rows-insert | 0.189 / 0.230 | - | - | 0.317 / 0.559 | 0.329 / 0.500 | 0.075 | met |
| json-rows-update | 0.283 / 0.338 | - | - | 0.410 / 0.719 | 0.381 / 0.500 | 0.136 | met |
| transaction | 0.050 / 0.060 | 0.146 / 0.297 | 0.143 / 0.275 | 0.124 / 0.214 | 0.154 / 0.500 | 0.057 | met |
| record-create | 0.043 / 0.069 | 0.099 / 0.135 | 0.101 / 0.172 | 0.065 / 0.106 | 0.037 / 0.500 | 0.049 | met |
| record-update | 0.057 / 0.068 | 0.073 / 0.095 | 0.074 / 0.184 | 0.075 / 0.130 | 0.062 / 0.500 | 0.029 | met |
| record-save | 0.033 / 0.048 | - | - | 0.052 / 0.087 | 0.039 / 0.500 | 0.027 | met |
| record-sql-read | 0.107 / 0.168 | - | - | 0.181 / 0.343 | 0.175 / 0.500 | - | met |
| dbx-exp | 0.097 / 0.148 | - | - | 0.118 / 0.256 | 0.108 / 0.500 | - | met |
| detail | 0.041 / 0.055 | 0.184 / 0.507 | 0.191 / 0.494 | 0.127 / 0.263 | 0.208 / 0.500 | - | met |
| views-2 | 0.063 / 0.078 | 0.322 / 0.878 | 0.323 / 0.964 | 0.215 / 0.649 | 0.571 / 0.500 | - | missed |
| views-100 | 0.647 / 1.005 | 1.111 / 2.438 | 1.151 / 2.522 | 0.885 / 2.065 | 1.060 / 0.500 | - | missed |
| verify | 0.046 / 0.059 | 0.245 / 0.643 | 0.247 / 0.682 | 0.170 / 0.486 | 0.427 / 0.500 | - | met |
| asset-patch | 0.050 / 0.154 | 0.198 / 0.483 | 0.198 / 0.491 | 0.148 / 0.342 | 0.188 / 0.500 | 0.034 | met |
| claim | 0.048 / 0.066 | 0.200 / 0.481 | 0.205 / 0.549 | 0.165 / 0.550 | 0.484 / 0.500 | 0.029 | met |

Individual p95 over the p95 budget: bulk-insert-json, bulk-insert-bind, views-2, views-100.

#### Budget, large scale (batch means)

| fixture | stmts | vanilla-plain p50 / p95 | worktree p50 / p95 | p50 overhead / budget | p95 overhead / budget | worktree p50 trial range | vanilla-plain p50 trial range | budget |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| pk | 1 | 0.022 / 0.027 | 0.096 / 0.115 | 0.074 / 0.200 | 0.088 / 0.500 | 0.086-0.098 | 0.021-0.029 | met |
| pk-vary | 1 | 0.022 / 0.028 | 0.094 / 0.112 | 0.072 / 0.200 | 0.084 / 0.500 | 0.076-0.107 | 0.021-0.024 | met |
| shape-vary | 1 | 0.020 / 0.025 | 0.087 / 0.106 | 0.068 / 0.200 | 0.081 / 0.500 | 0.083-0.095 | 0.019-0.020 | met |
| in-1 | 1 | 0.022 / 0.028 | 0.096 / 0.117 | 0.074 / 0.200 | 0.088 / 0.500 | 0.096-0.110 | 0.021-0.023 | met |
| in-2 | 1 | 0.029 / 0.035 | 0.109 / 0.151 | 0.081 / 0.200 | 0.116 / 0.500 | 0.104-0.137 | 0.028-0.029 | met |
| in-20 | 1 | 0.094 / 0.115 | 0.181 / 0.227 | 0.087 / 0.200 | 0.112 / 0.500 | 0.176-0.195 | 0.087-0.144 | met |
| in-100 | 1 | 0.388 / 0.546 | 0.530 / 0.671 | 0.142 / 0.200 | 0.125 / 0.500 | 0.468-0.610 | 0.346-0.469 | met |
| rows-1-narrow | 1 | 0.021 / 0.025 | 0.105 / 0.118 | 0.084 / 0.200 | 0.093 / 0.500 | 0.096-0.116 | 0.021-0.024 | met |
| rows-10-narrow | 1 | 0.035 / 0.048 | 0.118 / 0.146 | 0.083 / 0.200 | 0.099 / 0.500 | 0.108-0.131 | 0.032-0.036 | met |
| rows-100-narrow | 1 | 0.151 / 0.186 | 0.244 / 0.345 | 0.093 / 0.200 | 0.159 / 0.500 | 0.238-0.270 | 0.140-0.169 | met |
| rows-1-wide | 1 | 0.051 / 0.063 | 0.195 / 0.229 | 0.145 / 0.200 | 0.166 / 0.500 | 0.189-0.312 | 0.050-0.058 | met |
| rows-10-wide | 1 | 0.134 / 0.172 | 0.263 / 0.303 | 0.129 / 0.200 | 0.131 / 0.500 | 0.257-0.285 | 0.117-0.160 | met |
| rows-100-wide | 1 | 0.862 / 1.139 | 0.874 / 1.067 | 0.012 / 0.200 | -0.072 / 0.500 | 0.829-1.383 | 0.777-0.891 | met |
| nullable | 1 | 0.050 / 0.071 | 0.139 / 0.200 | 0.089 / 0.200 | 0.129 / 0.500 | 0.126-0.354 | 0.048-0.096 | met |
| left-join | 1 | 0.069 / 0.086 | 0.173 / 0.219 | 0.104 / 0.200 | 0.133 / 0.500 | 0.154-0.298 | 0.063-0.128 | met |
| aggregate | 1 | 0.041 / 0.056 | 0.162 / 0.193 | 0.121 / 0.200 | 0.138 / 0.500 | 0.130-0.254 | 0.036-0.051 | met |
| raw-condition | 1 | 0.133 / 0.169 | 0.233 / 0.300 | 0.099 / 0.200 | 0.131 / 0.500 | 0.207-0.244 | 0.123-0.138 | met |
| keyset | 1 | 0.799 / 0.975 | 0.169 / 0.208 | -0.629 / 0.200 | -0.767 / 0.500 | 0.150-0.201 | 0.753-0.861 | met |
| keyset-bounded | 1 | 0.049 / 0.061 | 0.182 / 0.258 | 0.133 / 0.200 | 0.197 / 0.500 | 0.142-0.185 | 0.047-0.055 | met |
| derived-count | 1 | 0.074 / 0.092 | 0.219 / 0.266 | 0.144 / 0.200 | 0.174 / 0.500 | 0.194-0.228 | 0.072-0.086 | met |
| cross-join | 1 | 0.101 / 0.141 | 0.202 / 0.273 | 0.100 / 0.200 | 0.132 / 0.500 | 0.176-0.206 | 0.096-0.113 | met |
| partial-index | 1 | 0.035 / 0.046 | 0.131 / 0.177 | 0.096 / 0.200 | 0.131 / 0.500 | 0.128-0.145 | 0.031-0.044 | met |
| insert | 1 | 0.030 / 0.036 | 0.075 / 0.102 | 0.045 / 0.200 | 0.066 / 0.500 | 0.072-0.093 | 0.026-0.036 | met |
| update | 1 | 0.020 / 0.026 | 0.062 / 0.086 | 0.043 / 0.200 | 0.059 / 0.500 | 0.058-0.085 | 0.019-0.027 | met |
| delete | 1 | 0.024 / 0.034 | 0.051 / 0.067 | 0.027 / 0.200 | 0.033 / 0.500 | 0.050-0.063 | 0.021-0.028 | met |
| bulk-insert-json | 1 | 0.160 / 0.197 | 0.537 / 0.661 | 0.377 / 0.200 | 0.464 / 0.500 | 0.513-0.632 | 0.148-0.172 | missed p50 |
| bulk-insert-bind | 1 | 0.241 / 0.290 | 0.543 / 0.631 | 0.302 / 0.200 | 0.341 / 0.500 | 0.513-0.631 | 0.209-0.255 | missed p50 |
| json-rows-insert-7 | 1 | 0.234 / 0.280 | 0.397 / 0.465 | 0.163 / 0.200 | 0.185 / 0.500 | 0.352-0.403 | 0.209-0.237 | met |
| json-rows-insert | 1 | 0.186 / 0.222 | 0.324 / 0.396 | 0.137 / 0.200 | 0.174 / 0.500 | 0.316-0.340 | 0.174-0.202 | met |
| json-rows-update | 1 | 0.294 / 0.698 | 0.388 / 1.007 | 0.094 / 0.200 | 0.309 / 0.500 | 0.382-0.454 | 0.281-0.340 | met |
| transaction | 2 | 0.048 / 0.201 | 0.132 / 0.512 | 0.084 / 0.200 | 0.312 / 0.500 | 0.120-0.134 | 0.045-0.052 | met |
| record-create | 1 | 0.036 / 0.045 | 0.057 / 0.068 | 0.021 / 0.200 | 0.023 / 0.500 | 0.053-0.059 | 0.035-0.039 | met |
| record-update | 2 | 0.060 / 0.074 | 0.074 / 0.093 | 0.014 / 0.200 | 0.019 / 0.500 | 0.072-0.085 | 0.058-0.063 | met |
| record-save | 1 | 0.034 / 0.043 | 0.055 / 0.066 | 0.021 / 0.200 | 0.023 / 0.500 | 0.052-0.059 | 0.033-0.039 | met |
| record-sql-read | 1 | 0.110 / 0.143 | 0.184 / 0.247 | 0.074 / 0.200 | 0.105 / 0.500 | 0.170-0.197 | 0.108-0.116 | met |
| dbx-exp | 1 | 0.091 / 0.106 | 0.115 / 0.128 | 0.024 / 0.200 | 0.022 / 0.500 | 0.110-0.159 | 0.089-0.148 | met |
| detail | 1 | 0.037 / 0.044 | 0.134 / 0.175 | 0.097 / 0.200 | 0.132 / 0.500 | 0.115-0.229 | 0.036-0.062 | met |
| views-2 | 2 | 0.059 / 0.081 | 0.223 / 0.316 | 0.164 / 0.200 | 0.235 / 0.500 | 0.222-0.447 | 0.057-0.088 | met |
| views-100 | 2 | 0.630 / 0.900 | 0.885 / 0.994 | 0.254 / 0.200 | 0.094 / 0.500 | 0.838-1.720 | 0.610-1.036 | missed p50 |
| verify | 2 | 0.045 / 0.064 | 0.178 / 0.202 | 0.133 / 0.200 | 0.138 / 0.500 | 0.169-0.343 | 0.042-0.075 | met |
| asset-patch | 2 | 0.053 / 0.088 | 0.163 / 0.373 | 0.110 / 0.200 | 0.285 / 0.500 | 0.147-0.345 | 0.050-0.084 | met |
| claim | 2 | 0.067 / 0.091 | 0.183 / 0.370 | 0.116 / 0.200 | 0.280 / 0.500 | 0.182-0.230 | 0.064-0.106 | met |

Missed: bulk-insert-json (p50), bulk-insert-bind (p50), views-100 (p50).

#### Against post-D1 in the same trials, large scale

A change counts when it exceeds the larger trial range (relative) of the two cells.

| fixture | regression path | post-D1 p50 (trial range) | final p50 (trial range) | change vs post-D1 | verdict |
|---|---|---:|---:|---:|---|
| pk |  | 0.142 (10.8 %) | 0.096 (11.6 %) | -32.6 % | faster |
| pk-vary |  | 0.141 (10.9 %) | 0.094 (33.1 %) | -33.2 % | faster |
| shape-vary |  | 0.136 (17.5 %) | 0.087 (14.5 %) | -35.9 % | faster |
| in-1 |  | 0.148 (10.5 %) | 0.096 (14.6 %) | -35.3 % | faster |
| in-2 |  | 0.156 (11.3 %) | 0.109 (30.0 %) | -30.2 % | faster |
| in-20 |  | 0.258 (38.6 %) | 0.181 (10.5 %) | -29.6 % | within noise |
| in-100 |  | 0.605 (12.4 %) | 0.530 (26.8 %) | -12.4 % | within noise |
| rows-1-narrow |  | 0.180 (16.8 %) | 0.105 (19.0 %) | -41.8 % | faster |
| rows-10-narrow |  | 0.187 (16.3 %) | 0.118 (19.4 %) | -37.0 % | faster |
| rows-100-narrow |  | 0.318 (13.2 %) | 0.244 (13.0 %) | -23.1 % | faster |
| rows-1-wide |  | 0.259 (85.4 %) | 0.195 (63.4 %) | -24.5 % | within noise |
| rows-10-wide |  | 0.321 (12.2 %) | 0.263 (10.9 %) | -18.2 % | faster |
| rows-100-wide |  | 0.982 (24.0 %) | 0.874 (63.4 %) | -11.0 % | within noise |
| nullable |  | 0.200 (144.5 %) | 0.139 (164.3 %) | -30.7 % | within noise |
| left-join |  | 0.253 (81.4 %) | 0.173 (83.5 %) | -31.8 % | within noise |
| aggregate |  | 0.237 (81.1 %) | 0.162 (76.4 %) | -31.7 % | within noise |
| raw-condition |  | 0.304 (25.1 %) | 0.233 (15.9 %) | -23.5 % | within noise |
| keyset |  | 0.972 (13.9 %) | 0.169 (29.9 %) | -82.6 % | faster |
| partial-index |  | 0.211 (28.6 %) | 0.131 (13.4 %) | -37.8 % | faster |
| insert | yes | 0.088 (33.5 %) | 0.075 (27.8 %) | -13.9 % | within noise |
| update | yes | 0.073 (39.5 %) | 0.062 (42.7 %) | -14.3 % | within noise |
| delete |  | 0.060 (23.7 %) | 0.051 (25.9 %) | -14.4 % | within noise |
| bulk-insert-json | yes | 0.634 (19.6 %) | 0.537 (22.2 %) | -15.4 % | within noise |
| bulk-insert-bind |  | 0.644 (15.2 %) | 0.543 (21.6 %) | -15.7 % | within noise |
| transaction |  | 0.155 (31.1 %) | 0.132 (10.4 %) | -14.9 % | within noise |
| record-create |  | 0.093 (8.0 %) | 0.057 (10.7 %) | -39.1 % | faster |
| record-update |  | 0.077 (10.9 %) | 0.074 (17.1 %) | -4.0 % | within noise |
| detail | yes | 0.196 (65.8 %) | 0.134 (85.0 %) | -31.8 % | within noise |
| views-2 | yes | 0.369 (105.0 %) | 0.223 (100.8 %) | -39.5 % | within noise |
| views-100 | yes | 1.138 (119.3 %) | 0.885 (99.7 %) | -22.3 % | within noise |
| verify | yes | 0.263 (95.1 %) | 0.178 (98.0 %) | -32.5 % | within noise |
| asset-patch | yes | 0.214 (98.7 %) | 0.163 (121.8 %) | -23.9 % | within noise |
| claim | yes | 0.245 (72.2 %) | 0.183 (26.4 %) | -25.2 % | within noise |

Slower than post-D1 beyond noise: none.

#### Individual executions, large scale

| fixture | vanilla-plain p50 / p95 | 0.1.0 p50 / p95 | post-D1 p50 / p95 | worktree p50 / p95 | p95 overhead / budget | reset per op (excluded) | budget |
|---|---:|---:|---:|---:|---:|---:|---|
| pk | 0.022 / 0.027 | 0.114 / 0.271 | 0.113 / 0.298 | 0.077 / 0.129 | 0.102 / 0.500 | - | met |
| pk-vary | 0.023 / 0.029 | 0.115 / 0.289 | 0.114 / 0.270 | 0.078 / 0.162 | 0.133 / 0.500 | - | met |
| shape-vary | 0.021 / 0.027 | 0.110 / 0.260 | 0.111 / 0.286 | 0.074 / 0.189 | 0.162 / 0.500 | - | met |
| in-1 | 0.023 / 0.025 | 0.126 / 0.282 | 0.126 / 0.300 | 0.081 / 0.119 | 0.094 / 0.500 | - | met |
| in-2 | 0.029 / 0.035 | 0.129 / 0.304 | 0.131 / 0.307 | 0.094 / 0.212 | 0.177 / 0.500 | - | met |
| in-20 | 0.095 / 0.107 | 0.218 / 0.488 | 0.217 / 0.545 | 0.166 / 0.375 | 0.268 / 0.500 | - | met |
| in-100 | 0.376 / 0.445 | 0.584 / 1.205 | 0.558 / 1.148 | 0.480 / 0.998 | 0.553 / 0.500 | - | missed |
| rows-1-narrow | 0.022 / 0.029 | 0.149 / 0.370 | 0.146 / 0.387 | 0.087 / 0.198 | 0.169 / 0.500 | - | met |
| rows-10-narrow | 0.033 / 0.040 | 0.153 / 0.379 | 0.155 / 0.417 | 0.096 / 0.231 | 0.191 / 0.500 | - | met |
| rows-100-narrow | 0.142 / 0.179 | 0.267 / 0.630 | 0.270 / 0.707 | 0.209 / 0.486 | 0.307 / 0.500 | - | met |
| rows-1-wide | 0.052 / 0.060 | 0.217 / 0.473 | 0.221 / 0.572 | 0.169 / 0.315 | 0.255 / 0.500 | - | met |
| rows-10-wide | 0.129 / 0.216 | 0.289 / 0.693 | 0.271 / 0.582 | 0.232 / 0.428 | 0.212 / 0.500 | - | met |
| rows-100-wide | 0.821 / 1.515 | 0.883 / 1.796 | 0.906 / 1.930 | 0.816 / 1.773 | 0.258 / 0.500 | - | met |
| nullable | 0.052 / 0.065 | - | 0.166 / 0.373 | 0.114 / 0.235 | 0.170 / 0.500 | - | met |
| left-join | 0.068 / 0.076 | - | 0.216 / 0.440 | 0.149 / 0.255 | 0.179 / 0.500 | - | met |
| aggregate | 0.040 / 0.062 | - | 0.196 / 0.473 | 0.136 / 0.288 | 0.226 / 0.500 | - | met |
| raw-condition | 0.134 / 0.204 | 0.287 / 0.511 | 0.290 / 0.606 | 0.231 / 0.400 | 0.196 / 0.500 | - | met |
| keyset | 0.798 / 1.522 | 0.945 / 1.651 | 0.930 / 1.606 | 0.143 / 0.352 | -1.170 / 0.500 | - | met |
| keyset-bounded | 0.049 / 0.061 | - | - | 0.148 / 0.314 | 0.253 / 0.500 | - | met |
| derived-count | 0.084 / 0.105 | - | - | 0.190 / 0.414 | 0.309 / 0.500 | - | met |
| cross-join | 0.105 / 0.149 | - | - | 0.195 / 0.349 | 0.200 / 0.500 | - | met |
| partial-index | 0.034 / 0.054 | 0.160 / 0.415 | 0.164 / 0.442 | 0.119 / 0.255 | 0.201 / 0.500 | - | met |
| insert | 0.025 / 0.034 | 0.075 / 0.118 | 0.080 / 0.219 | 0.064 / 0.136 | 0.102 / 0.500 | 0.029 | met |
| update | 0.019 / 0.027 | 0.063 / 0.089 | 0.062 / 0.138 | 0.052 / 0.104 | 0.077 / 0.500 | 0.031 | met |
| delete | 0.022 / 0.037 | 0.055 / 0.088 | 0.050 / 0.097 | 0.047 / 0.084 | 0.047 / 0.500 | 0.016 | met |
| bulk-insert-json | 0.143 / 0.163 | 0.549 / 1.337 | 0.537 / 1.322 | 0.451 / 1.109 | 0.946 / 0.500 | 0.057 | missed |
| bulk-insert-bind | 0.208 / 0.348 | 0.536 / 1.317 | 0.544 / 1.431 | 0.451 / 1.131 | 0.783 / 0.500 | 0.058 | missed |
| json-rows-insert-7 | 0.214 / 0.249 | - | - | 0.348 / 0.686 | 0.437 / 0.500 | 0.056 | met |
| json-rows-insert | 0.181 / 0.245 | - | - | 0.291 / 0.558 | 0.313 / 0.500 | 0.056 | met |
| json-rows-update | 0.280 / 0.327 | - | - | 0.382 / 0.755 | 0.428 / 0.500 | 0.231 | met |
| transaction | 0.046 / 0.053 | 0.141 / 0.200 | 0.140 / 0.202 | 0.119 / 0.249 | 0.196 / 0.500 | 0.077 | met |
| record-create | 0.034 / 0.041 | 0.092 / 0.120 | 0.092 / 0.109 | 0.052 / 0.061 | 0.020 / 0.500 | 0.026 | met |
| record-update | 0.055 / 0.064 | 0.071 / 0.086 | 0.070 / 0.086 | 0.071 / 0.093 | 0.029 / 0.500 | 0.023 | met |
| record-save | 0.031 / 0.039 | - | - | 0.047 / 0.065 | 0.026 / 0.500 | 0.022 | met |
| record-sql-read | 0.111 / 0.167 | - | - | 0.173 / 0.366 | 0.199 / 0.500 | - | met |
| dbx-exp | 0.090 / 0.119 | - | - | 0.107 / 0.129 | 0.010 / 0.500 | - | met |
| detail | 0.038 / 0.042 | 0.164 / 0.380 | 0.170 / 0.455 | 0.118 / 0.160 | 0.118 / 0.500 | - | met |
| views-2 | 0.060 / 0.070 | 0.281 / 0.702 | 0.288 / 0.705 | 0.202 / 0.468 | 0.398 / 0.500 | - | met |
| views-100 | 0.616 / 0.868 | 1.008 / 1.932 | 1.011 / 1.911 | 0.793 / 1.612 | 0.744 / 0.500 | - | missed |
| verify | 0.044 / 0.052 | 0.222 / 0.545 | 0.239 / 0.591 | 0.153 / 0.370 | 0.318 / 0.500 | - | met |
| asset-patch | 0.051 / 0.102 | 0.186 / 0.353 | 0.192 / 0.574 | 0.146 / 0.228 | 0.126 / 0.500 | 0.038 | met |
| claim | 0.067 / 0.116 | 0.222 / 0.410 | 0.225 / 0.431 | 0.169 / 0.335 | 0.219 / 0.500 | 0.027 | met |

Individual p95 over the p95 budget: in-100, bulk-insert-json, bulk-insert-bind, views-100.

<!-- paired-report:end -->

## compact-values (after final-v2)

`results/compact-values.json`: 10 paired trials per scale, timing protocol 2. `before` is the pb-query source measured as
`worktree` in `final-v2`; `worktree` adds the flat cell list of `insertInto().values()`, field-declared `jsonRows` columns and
`inJson()`. One small trial, in which `vanilla-plain` ran at 1.51 times its fastest trial, was measured again. The tables of
`final-v2` above describe the tree before this change.

Change is the median of the paired trial differences. Overhead is over `vanilla-plain`, against 0.200 ms (p50) and 0.500 ms (p95).

| fixture | change small / large | p50 overhead small / large | p95 overhead small / large | individual p95 overhead small / large |
| --- | --- | --- | --- | --- |
| `bulk-insert-json` | -41.9 % / -39.8 % | 0.155 / 0.168 | 0.190 / 0.195 | 0.354 / 0.389 |
| `bulk-insert-bind` | -40.3 % / -40.3 % | 0.090 / 0.081 | 0.108 / 0.094 | 0.266 / 0.083 |
| `insert` | -13.4 % / -14.9 % | 0.034 / 0.032 | 0.043 / 0.038 | 0.048 / 0.047 |
| `json-rows-insert-7` | -1.2 % / +4.0 % (within noise) | 0.160 / 0.162 | 0.183 / 0.169 | 0.430 / 0.393 |
| `in-100` | -0.6 % / +0.8 % (within noise) | 0.132 / 0.135 | 0.118 / 0.120 | 0.306 / 0.424 |
| `views-100` | +0.3 % / +0.6 % (within noise) | 0.248 / 0.279 | 0.327 / 0.237 | 0.792 / 0.633 |
| `views-100-json` (new) | -12.6 % / -13.1 % against `views-100` | 0.244 / 0.296 | 0.307 / 0.296 | 0.759 / 0.802 |

- **`values()`: adopted.** Building the insert (`bulk-insert-bind~chain`) takes 0.13 ms instead of 0.33 to 0.35 ms. Both bulk
  inserts now meet every budget. SQL text, bindings and errors are unchanged.
- **`inJson()`: added as an API, not a fix for `views-100`.** One binding instead of 100 makes the same reads about 13 % faster,
  but the hand-written query gains 16 to 18 % from the same change, so the overhead stays over the p50 budget.
  `views-2`, the same two queries with 2 ids, already costs 0.157 / 0.165 ms: most of the overhead is the fixed cost of two
  queries, not the bindings.
- `json_each` values are not always equal to bound ones on PocketBase 0.40.6 (SQLite 3.53.4): of 4000 random numbers the 3
  mismatches were integers beyond 2^53, and a number compared with a text column matches only when bound. `inJson()`
  rejects both.

### Individual p95 and garbage collection

Two runs each of the working tree at the Go default `GOGC=100` and at `GOGC=1600` (fewer collections), alternating: small
scale, 3 trials of 300 individual executions. The runs are shorter than the results contract asks for, so their files are not kept.
Reproduce with `GOGC=1600 npm run perf -- ... --singles 300`.

| fixture | p50 at 100 | p50 at 1600 | p95 at 100 | p95 at 1600 | vanilla p95 at 1600 |
| --- | --- | --- | --- | --- | --- |
| `views-100` | 0.743, 0.776 | 0.746, 0.737 | 1.371, 1.548 | 0.826, 0.787 | 0.625, 0.636 |
| `views-100-json` | 0.665, 0.656 | 0.663, 0.655 | 1.361, 1.365 | 0.736, 0.701 | 0.521, 0.597 |
| `in-100` | 0.407, 0.417 | 0.404, 0.403 | 0.803, 0.904 | 0.435, 0.441 | 0.355, 0.345 |
| `views-2` | 0.187, 0.184 | 0.191, 0.186 | 0.476, 0.474 | 0.230, 0.239 | 0.062, 0.066 |
| `bulk-insert-bind` | 0.278, 0.282 | 0.277, 0.276 | 0.532, 1.132 | 0.407, 0.301 | 0.231, 0.222 |

With fewer collections p50 does not move and the p95 overhead of every fixture falls below 0.500 ms, so garbage collection causes
most of the individual p95 overhead. pb-query meets it more often than the hand-written query because it allocates more per
operation. This is a diagnosis, not a recommended server setting: a higher `GOGC` uses more memory.

## exact-json-rows (after compact-values)

`jsonRows` now copies each checked value into a new row before `JSON.stringify`, instead of serializing the caller's rows; without
the copy a row's `toJSON()` can replace a checked value. `results/exact-json-rows.json`: 10 paired trials per scale, timing
protocol 2. `before` is the source without the copy and the 2^53 check; `worktree` has both. Overhead is over `vanilla-plain`.

| fixture | p50 change small / large (ms) | p50 overhead before, small / large | p50 overhead after, small / large | p95 overhead after, small / large | individual p95 overhead after, small / large |
| --- | --- | --- | --- | --- | --- |
| `json-rows-insert-7` | +0.021 / +0.023 | 0.205 / 0.215 | 0.231 / 0.242 | 0.262 / 0.280 | 0.538 / 0.613 |
| `json-rows-insert` | +0.017 / +0.018 | 0.172 / 0.179 | 0.188 / 0.197 | 0.215 / 0.225 | 0.366 / 0.458 |
| `json-rows-update` | +0.004 / +0.018 (within noise) | 0.158 / 0.164 | 0.161 / 0.172 | 0.212 / 0.234 | 0.430 / 0.472 |
| `bulk-insert-bind` (control) | -0.000 / +0.002 (within noise) | 0.109 / 0.106 | 0.106 / 0.106 | 0.124 / 0.121 | 0.317 / 0.217 |

- The copy costs about 0.02 ms for 20 rows (4 to 5 %). It stays: it is what makes the runtime check hold.
- **`json-rows-insert-7` misses the 0.200 ms p50 budget in this run.** The run had other load (one-minute average about 6), and
  `before`, at 0.160 / 0.162 ms in `compact-values`, is over the budget here too. So the copy alone is not shown to cause the
  miss, and a pass is not shown either. The other `jsonRows` fixtures meet the p50 budget.

## plain-array (after exact-json-rows)

`in()`, `notIn()`, `inJson()`, `notInJson()` and `jsonRows` copy the caller's array by index into a plain array instead of calling
its `slice()` or `map()`. An overridden `slice()` could empty a checked `notIn()` list, so that a DELETE compiled to
`WHERE 1 = 1`. `results/plain-array.json`: 5 paired trials per scale, timing protocol 2, on a machine with other load (one-minute
average 6 to 7). `before` is the source before the change. Figures are p50, small / large, in ms.

| fixture | change | overhead over `vanilla-plain` before | after |
| --- | --- | --- | --- |
| `in-20` | +0.001 / +0.006 (within noise) | 0.117 / 0.124 | 0.118 / 0.125 |
| `in-100` | +0.018 / +0.016 | 0.179 / 0.178 | 0.197 / 0.188 |
| `views-100` | +0.029 / +0.071 (trials differ in sign) | 0.357 / 0.365 | 0.385 / 0.405 |
| `views-100-json` | +0.026 / +0.028 | 0.373 / 0.396 | 0.398 / 0.424 |
| `json-rows-insert-7` | +0.008 / +0.009 (within noise) | 0.258 / 0.259 | 0.264 / 0.257 |

- Copying 100 values by index costs about 0.02 ms. It stays: it keeps the missing-condition guard of writes sound.
- `in-20` and `in-100` meet the 0.200 ms p50 budget, `in-100` narrowly. `views-100`, `views-100-json` and `json-rows-insert-7` miss
  it, before and after the change.
- The check that a list length is a valid array length (one check per list) was added after this run and is not measured.

## select-baseline (before the select work)

`results/select-baseline.json` and `diagnostics/select-baseline.json` measure the unchanged package source of commit 56b5ec9, which holds
every change above, including the list-length check that `plain-array` did not measure. `baseline` (`git:56b5ec9`) and `worktree` are the
same source, so their difference is noise.

- Command: `npm run perf -- --name select-baseline --variants baseline=git:56b5ec9,worktree,vanilla-native,vanilla-plain --sample-ms 5 --max-load 5`,
  in three chunks with `--resume` and `--max-minutes`. Every fixture, both scales, 5 paired trials of 200 samples and 200 individual
  executions, timing protocol 2, Go's default GC setting. `--sample-ms 5` is the sample target of the candidate runs that are compared with it.
- Load limit: 5. Every trial started below it (one-minute average 3.5 to 4.9). Other programs of the user kept running, and the small-scale
  trials 0, 1 and 3 ended above it, at 5.6, 7.0 and 5.7; the large-scale trials ended at 3.7 to 4.3. The small scale is therefore noisier.
- Load average at the start 4.46, at the end 4.34. Swap used at the start 17,105 MB, at the end 17,027 MB of 18,432 MB.
- Discarded trials: none. No trial reached the busy ratio of 1.25. An earlier attempt with one timing trial was thrown away as a whole and
  started again, because a file search of this session was still running next to it.
- Re-measured `~slots` cells: the four `~slots` cells (`views-2`, `views-20`, `views-100`, `views-100-json`) were measured again in both files after
  the cell was corrected to look up the JSVM helpers once per query, as `runSelect` does (the first form looked them up once for the pair of
  queries, so it left that cost in the derived conversion). Timing: `npm run perf -- --name select-baseline-slots --into select-baseline.json
  --fixtures views-2~slots,views-20~slots,views-100~slots,views-100-json~slots --variants baseline=git:56b5ec9,worktree=git:56b5ec9,vanilla-native,vanilla-plain
  --sample-ms 5 --max-load 5 --cold-fixtures ""`, both scales, 5 paired trials of 200 samples and 200 individual executions, timing protocol 2.
  `worktree` is `git:56b5ec9` again here because the working tree has changed since this run, so `baseline` and `worktree` stay identical sources.
  Load limit 5; every trial started at 3.4 to 4.8 and ended at 3.4 to 5.2; no trial was discarded. The file's `reMeasured` entry holds the run. Allocation:
  `npm run gc -w tests/perf -- --name select-baseline-slots --into select-baseline.json` with the same fixtures and variants, 5 trials of 4,000 operations,
  recorded in the `reMeasured` entry of `diagnostics/select-baseline.json`. All other cells are those of the first run, and they are the thresholds of
  the recorded candidates. Builder, compile and execution are therefore from the first run and scan preparation from the second, so the derived
  conversion (`prebuilt` - `compile` - `slots` - `exec`, plus `chain`) mixes cells of two runs. The re-measure changed scan preparation by at most
  0.001 ms and 2 KB per operation, and the conversion by at most 0.001 ms and 1 KB. Swap used at the end of the second run: 7,557 MB of 8,192 MB.

### Stages

p50 in ms, small / large, of `worktree`; each fixture is a pair of queries. m = measured in one cell, d = derived from cells
(`selectStages` in the file names them). Scan preparation includes the scannable-key check. Conversion is the remainder. Overhead is over `vanilla-plain`.

| fixture | builder (d) | compile (d) | scan preparation (m) | execution (m) | conversion (d) | full (m) | `vanilla-plain` (m) | p50 overhead | individual p95 overhead |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `views-2` | 0.099 / 0.099 | 0.058 / 0.059 | 0.017 / 0.017 | 0.040 / 0.040 | 0.015 / 0.013 | 0.247 / 0.250 | 0.060 / 0.063 | 0.187 / 0.187 | 0.428 / 0.309 |
| `views-20` | 0.116 / 0.112 | 0.074 / 0.070 | 0.017 / 0.017 | 0.093 / 0.095 | 0.060 / 0.056 | 0.386 / 0.396 | 0.178 / 0.180 | 0.208 / 0.216 | 0.438 / 0.476 |
| `views-100` | 0.157 / 0.155 | 0.114 / 0.114 | 0.017 / 0.017 | 0.326 / 0.335 | 0.260 / 0.252 | 0.964 / 0.990 | 0.659 / 0.714 | 0.305 / 0.275 | 1.086 / 0.659 |
| `views-100-json` | 0.174 / 0.164 | 0.066 / 0.064 | 0.018 / 0.017 | 0.260 / 0.267 | 0.251 / 0.222 | 0.822 / 0.874 | 0.519 / 0.586 | 0.303 / 0.288 | 0.924 / 0.785 |

`views-100` misses both targets (0.200 ms p50, 0.500 ms individual p95) at both scales.
Scope validation of a select is a compile-time type check and has no runtime stage. The checks that do run in the select path (duplicate output
key, duplicate join alias, limit and offset) are part of the builder.

### Fixed cost and cost per id

Least-squares line over 2, 20 and 100 ids (all derived). Fixed is per pair of queries, so one query costs about half of it.

| | builder | compile | scan preparation | execution | conversion | full | `vanilla-plain` | overhead |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| fixed, small (ms) | 0.101 | 0.060 | 0.017 | 0.034 | 0.009 | 0.236 | 0.052 | 0.184 |
| fixed, large (ms) | 0.099 | 0.058 | 0.017 | 0.035 | 0.008 | 0.240 | 0.048 | 0.191 |
| per id, small (us) | 0.57 | 0.55 | 0.00 | 2.92 | 2.51 | 7.29 | 6.08 | 1.20 |
| per id, large (us) | 0.56 | 0.55 | 0.00 | 3.00 | 2.44 | 7.51 | 6.66 | 0.85 |

- Of the overhead of `views-100`, 0.18 to 0.19 ms is the fixed cost of two queries and about 0.1 ms grows with the ids.
- Builder, compile and scan preparation have no counterpart of that size in the hand-written query. Their fixed part, 0.17 to 0.18 ms, is
  nearly the whole fixed overhead; the builder alone is more than half of it.

### Allocation

`npm run gc -w tests/perf -- --name select-baseline --variants baseline=git:56b5ec9,worktree,vanilla-native,vanilla-plain`: small scale, 5 trials
of 4,000 operations per cell, `GODEBUG=gctrace=1`, `GOGC=100` (default). KB (1,024 bytes) per operation of `worktree`, derived from the GC log
as described in `README.md`. Full, vanilla and the stage cells are measured (at least 10 collections in every trial) except those marked e
(estimated). Builder, compile and conversion are differences of cells.

| fixture | builder | compile | scan preparation | execution | conversion | full | `vanilla-native` | `vanilla-plain` | collections per 1,000 operations, `worktree` / `vanilla-plain` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `views-2` | 155 | 72 | 33 | 21 e | 11 | 291 | 38 | 44 | 32.25 / 5 |
| `views-20` | 160 | 85 | 34 | 37 | 79 | 400 | 70 | 110 | 41.5 / 11.5 |
| `views-100` | 182 | 131 | 34 | 100 | 390 | 864 | 197 | 395 | 86.25 / 39 |
| `views-100-json` | 179 | 73 | 33 | 42 | 380 | 741 | 77 | 274 | 72.75 / 26.75 |

- Estimated inputs: the `~ids` cells, which the builder figure subtracts (too few collections to give bytes for 2 ids, counted as 0 there;
  5 KB for 20 ids and 26 KB for 100), and `views-2~exec`. The derived figures that use them are estimates too.
- `views-2` allocates 6.6 times as much as the hand-written pair. The builder is the largest fixed cause (155 KB, 53 %), then compile (72 KB).
- With 100 ids the conversion is the largest cause: 390 KB against 198 KB for the same conversion in the hand-written query
  (`vanilla-plain` minus `vanilla-native`).
- Go function-level allocation profiling was not done: the machine has no Go toolchain to build a PocketBase with profiling.

### Difference of identical sources

`worktree` against `baseline`, paired by trial. The adoption rule uses the largest difference of one small-scale trial, in either direction.

| fixture | p50 overhead of `worktree`, small / large (ms) | median p50 change, small / large | largest p50 difference, small / large | largest individual p95 difference, small / large | bytes per operation: median change, largest difference |
|---|---:|---:|---:|---:|---:|
| `pk` | 0.077 / 0.073 | -0.2 % / +0.3 % | 15.1 % / 0.7 % | 50.0 % / 50.0 % | - |
| `rows-100-wide` | 0.096 / 0.074 | -0.8 % / -0.3 % | 3.1 % / 8.0 % | 16.3 % / 5.1 % | - |
| `in-100` | 0.134 / 0.123 | +0.1 % / -2.3 % | 5.4 % / 8.5 % | 14.7 % / 6.4 % | - |
| `views-2` | 0.187 / 0.187 | +0.7 % / +3.5 % | 13.3 % / 12.4 % | 34.3 % / 17.6 % | +0.0 %, 4.0 % |
| `views-20` | 0.208 / 0.216 | -1.7 % / +1.1 % | 4.4 % / 2.1 % | 51.0 % / 42.5 % | +0.3 %, 0.5 % |
| `views-100` | 0.305 / 0.275 | -1.2 % / -5.4 % | 11.0 % / 8.0 % | 45.9 % / 10.8 % | -0.2 %, 0.4 % |
| `views-100-json` | 0.303 / 0.288 | -0.6 % / -1.0 % | 10.9 % / 5.0 % | 18.5 % / 17.2 % | +0.2 %, 0.3 % |
| `bulk-insert-bind` | 0.083 / 0.083 | -2.4 % / +0.7 % | 6.5 % / 7.5 % | 31.4 % / 61.5 % | - |
| `json-rows-insert-7` | 0.206 / 0.200 | -1.7 % / +0.6 % | 9.7 % / 5.1 % | 23.6 % / 24.7 % | - |

- Individual p95 differs by up to 51 % between identical sources in these fixtures at the small scale, so only a large p95 effect can be shown. Bytes per operation of
  the full fixtures differ by 4 % at most, so an allocation change is judged on bytes first.
- The largest difference, not the median one, is the threshold. Resampling this run 1,000 times, a candidate that changes nothing would be
  rejected for a repeated chance slowdown in 94 % of the cases with the median difference as the threshold and in 1 % with the largest.
  The price: a p50 gain on the full `views-2`, `views-100` or `views-100-json` below 11 to 13 % is not adopted, nor is a slowdown of that size
  reported by the rule. The stage cells are quieter, for example 2.0 % for `views-2~chain`.

## Select read-path candidates

One change at a time, each against its own `before` snapshot and vanilla, judged by the rule in `README.md`. The way of judging was written
down before the first candidate run:

- Every candidate here removes objects allocated per query or per row, so it is judged by p50 and by measured bytes per operation. It is adopted
  if one of the two metrics adopts it. A p50 slowdown of another fixture that a rerun repeats rejects it under both.
- Timing: small scale, `--sample-ms 5 --max-load 5`, 5 paired trials of 200 samples and 200 individual executions, every fixture that is not a
  stage cell plus the stage cells named in the entry. A targeted p50 effect close to the variation gets 5 more trials (`.more.json`).
- Bytes: `diagnostics/select-<candidate>.json`, 5 trials of 4,000 operations, `GOGC=100`.
- The identical-source difference in bytes of `pk`, `in-100`, `rows-100-narrow` and `rows-100-wide` comes from
  `diagnostics/select-baseline-reads.json`, recorded on the unchanged source like `diagnostics/select-baseline.json`, which holds only the views
  fixtures.
- The target rows, the rule lines and the decision of every entry, here and under the builder candidates, are the output of
  `npm run candidate -w tests/perf -- select-<candidate> --targets <targets of the entry>`. It reads committed files only and takes the
  identical-source bytes of a fixture from whichever `select-baseline*` record holds it; the spec compares its output with the entries.
- A candidate adopted on bytes alone shows no p50 gain beyond the identical-source difference: it is known to save allocation, not time.

### select-convert: (1) result conversion, first form

- Files: `results/select-convert.json`, `results/select-convert.more.json`, `results/select-convert.rerun.json`, `diagnostics/select-convert.json`.
- Change: One indexed pass per row instead of `toArray()` and two nested callbacks, with the check for renamed output keys inside the cell loop.
- Stage share: Conversion is the largest allocation of `views-100`: 390 of 864 KB (45 %) and 0.260 of 0.964 ms (27 %) in `select-baseline`. `views-loop.json` had rejected a conversion without callbacks on time alone; its allocation was never measured, and this share is the new data.
- Environment: load limit 5; load average 4.66 at the start and 5.39 at the end, swap used 17,950 MB and 18,095 MB. `select-convert.json` trials started at 4.4 to 4.9 and ended at up to 6.6, discarded none; `select-convert.more.json` trials started at 4.1 to 4.9 and ended at up to 5.2, discarded none; `select-convert.rerun.json` trials started at 4.3 to 4.9 and ended at up to 5.4, discarded small 3 (vanilla at 1.46x).

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| in-100 (target) | p50 | 10 | -3.1 % | -12.6 % to +3.3 % | 5.4 % | 70.0 % |
| rows-100-narrow (target) | p50 | 10 | -14.3 % | -30.1 % to -5.7 % | 9.2 % | 100.0 % |
| rows-100-wide (target) | p50 | 10 | +5.0 % | -12.6 % to +11.6 % | 3.1 % | 30.0 % |
| views-100 (target) | p50 | 10 | -4.1 % | -19.7 % to +1.3 % | 11.0 % | 90.0 % |
| views-100-json (target) | p50 | 10 | -9.8 % | -22.7 % to +24.6 % | 10.9 % | 90.0 % |
| in-100 (target) | bytes | 5 | -18.4 % | -21.9 % to -17.9 % | 0.5 % | 100.0 % |
| rows-100-narrow (target) | bytes | 5 | -25.7 % | -26.8 % to -25.2 % | 0.5 % | 100.0 % |
| rows-100-wide (target) | bytes | 5 | -8.5 % | -8.9 % to -8.2 % | 0.5 % | 100.0 % |
| views-100 (target) | bytes | 5 | -20.0 % | -20.6 % to -19.4 % | 0.4 % | 100.0 % |
| views-100-json (target) | bytes | 5 | -23.4 % | -23.8 % to -21.8 % | 0.3 % | 100.0 % |
| rows-100-wide~prebuilt | p50 | 5 | +5.1 % | -2.1 % to +11.3 % | 9.1 % | 20.0 % |
| views-100~prebuilt | p50 | 5 | -6.3 % | -13.3 % to -4.2 % | 6.5 % | 100.0 % |

- Rule, p50: not adopted. the gain is not larger than the difference of identical sources; targeted median gain 4.1 %, identical sources 9.2 %, 76.0 % of 50 targeted trials improved.
- Rule, bytes: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 20.0 %, identical sources 0.5 %, 100.0 % of 25 targeted trials improved.
- Targets slower at p50 than identical sources differ: `rows-100-wide` +5.0 % (identical 3.1 %).
- Other fixtures slower at p50 than identical sources differ (41 compared): `record-update` +8.9 % (identical 3.6 %, not repeated by the rerun).
- Decision: adopted (bytes).
- **Adopted on bytes, then replaced by `select-convert-2`.** It shows no p50 gain beyond the identical-source difference, and `rows-100-wide`, a target, is 5.0 % slower at p50. A slower target does not reject a candidate; it was the reason to tighten the cell loop and measure the later form.

### select-convert-2: (1) result conversion, adopted form

- Files: `results/select-convert-2.json`, `results/select-convert-2.more.json`, `diagnostics/select-convert-2.json`.
- Change: The same pass with the column count read once and renamed keys handled per row by the existing `renamed()`, outside the cell loop. A short probe of three loop forms (4 trials, files not kept) led to it; a form with one shared callback per cell was somewhat faster on `rows-100-wide` but is not the single indexed pass this candidate was planned as. `before` is the same source as for `select-convert`.
- Stage share: As above.
- Environment: load limit 5; load average 4.02 at the start and 3.60 at the end, swap used 17,416 MB and 17,752 MB. `select-convert-2.json` trials started at 4.3 to 4.9 and ended at up to 5.2, discarded none; `select-convert-2.more.json` trials started at 4.0 to 4.7 and ended at up to 4.3, discarded none.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| in-100 (target) | p50 | 10 | -10.0 % | -15.7 % to -3.6 % | 5.4 % | 100.0 % |
| rows-100-narrow (target) | p50 | 5 | -10.3 % | -12.3 % to -9.1 % | 9.2 % | 100.0 % |
| rows-100-wide (target) | p50 | 10 | -0.9 % | -8.8 % to +14.7 % | 3.1 % | 60.0 % |
| views-100 (target) | p50 | 10 | -12.1 % | -17.7 % to -1.6 % | 11.0 % | 100.0 % |
| views-100-json (target) | p50 | 10 | -11.9 % | -15.8 % to -5.4 % | 10.9 % | 100.0 % |
| in-100 (target) | bytes | 5 | -19.4 % | -24.2 % to -17.5 % | 0.5 % | 100.0 % |
| rows-100-narrow (target) | bytes | 5 | -27.4 % | -27.6 % to -24.9 % | 0.5 % | 100.0 % |
| rows-100-wide (target) | bytes | 5 | -8.8 % | -10.1 % to -8.0 % | 0.5 % | 100.0 % |
| views-100 (target) | bytes | 5 | -19.3 % | -20.7 % to -18.2 % | 0.4 % | 100.0 % |
| views-100-json (target) | bytes | 5 | -23.4 % | -25.0 % to -21.8 % | 0.3 % | 100.0 % |
| rows-100-wide~prebuilt | p50 | 5 | -2.4 % | -15.7 % to +0.1 % | 9.1 % | 80.0 % |
| views-100~prebuilt | p50 | 5 | -12.7 % | -23.5 % to -1.0 % | 6.5 % | 100.0 % |

- Rule, p50: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 10.3 %, identical sources 9.2 %, 91.1 % of 45 targeted trials improved.
- Rule, bytes: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 19.4 %, identical sources 0.5 %, 100.0 % of 25 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (41 compared): none.
- Decision: adopted (p50 and bytes).
- **Adopted** by p50 and by bytes. `rows-100-wide` no longer gets slower. Conversion of `views-100` now allocates about as much as in the hand-written query (see the state below).

### select-parts: (2) compiled parts and nodes without object spread

- Files: `results/select-parts.json`, `results/select-parts.more.json`, `diagnostics/select-parts.json`.
- Change: `compileSelectParts`, `compileQuery`, `aggNode` and `caseNode` build their objects directly. The FROM source still binds last, so parameter numbers stay the same.
- Stage share: Compile is 72 of 291 KB (25 %) and 0.058 of 0.247 ms (24 %) of `views-2`.
- Environment: load limit 5; load average 3.33 at the start and 3.89 at the end, swap used 17,624 MB and 10,950 MB. `select-parts.json` trials started at 3.9 to 5.0 and ended at up to 6.1, discarded none; `select-parts.more.json` trials started at 4.3 to 4.7 and ended at up to 4.7, discarded none.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| pk (target) | p50 | 10 | -6.2 % | -16.8 % to +9.7 % | 15.1 % | 90.0 % |
| views-2 (target) | p50 | 10 | -7.4 % | -20.9 % to +4.5 % | 13.3 % | 90.0 % |
| views-20 (target) | p50 | 5 | -5.6 % | -8.5 % to -4.0 % | 4.4 % | 100.0 % |
| views-100 (target) | p50 | 10 | +0.2 % | -7.6 % to +12.8 % | 11.0 % | 50.0 % |
| pk (target) | bytes | 10 | -6.6 % | -11.5 % to -1.7 % | 5.2 % | 100.0 % |
| views-2 (target) | bytes | 10 | -6.4 % | -7.9 % to -4.7 % | 4.0 % | 100.0 % |
| views-20 (target) | bytes | 10 | -4.8 % | -6.5 % to -3.8 % | 0.5 % | 100.0 % |
| views-100 (target) | bytes | 10 | -3.0 % | -3.8 % to -1.8 % | 0.4 % | 100.0 % |
| pk~compile | p50 | 5 | -15.1 % | -15.8 % to -13.0 % | 3.0 % | 100.0 % |
| views-2~compile | p50 | 5 | -11.6 % | -12.6 % to -7.7 % | 19.6 % | 100.0 % |
| views-20~compile | p50 | 5 | -9.0 % | -11.2 % to -7.5 % | 2.6 % | 100.0 % |
| views-100~compile | p50 | 5 | -9.6 % | -11.7 % to -5.7 % | 10.0 % | 100.0 % |

- Rule, p50: not adopted. the gain is not larger than the difference of identical sources; targeted median gain 5.9 %, identical sources 12.2 %, 80.0 % of 35 targeted trials improved.
- Rule, bytes: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 5.6 %, identical sources 2.3 %, 100.0 % of 40 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (44 compared): none.
- Decision: adopted (bytes).
- **Adopted** on bytes. At p50 the targeted median gain stays inside the identical-source difference; the compile cells get 9 to 15 % faster.

### select-slots: (3) slot analysis without helper objects

- Files: `results/select-slots.json`, `results/select-slots.more.json`, `diagnostics/select-slots.json`.
- Change: `querySlots` of a plain select builds its entries in one pass: no closure per slot, no alias Set without a join, no intermediate slot arrays.
- Stage share: Scan preparation is 33 of 291 KB (11 %) and 0.017 of 0.247 ms (7 %) of `views-2`.
- Cell: `select-slots.json`, `select-slots.more.json` and `diagnostics/select-slots.json` hold the first form of the `~slots` cell, which looks up
  the helpers once for both queries; both sources run the same cell, so the comparison stands. The identical-source column of the `~slots` rows reads
  the re-measured `select-baseline.json`.
- Environment: load limit 5; load average 3.89 at the start and 3.79 at the end, swap used 10,918 MB and 10,404 MB. `select-slots.json` trials started at 3.2 to 4.4 and ended at up to 4.4, discarded none; `select-slots.more.json` trials started at 2.9 to 3.9 and ended at up to 3.9, discarded none.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| pk (target) | p50 | 10 | -6.7 % | -10.2 % to -4.4 % | 15.1 % | 100.0 % |
| views-2 (target) | p50 | 10 | -4.4 % | -6.6 % to +7.7 % | 13.3 % | 90.0 % |
| views-20 (target) | p50 | 5 | -6.4 % | -8.4 % to -4.1 % | 4.4 % | 100.0 % |
| views-100 (target) | p50 | 10 | -0.5 % | -7.7 % to +12.9 % | 11.0 % | 50.0 % |
| pk (target) | bytes | 5 | -12.7 % | -15.0 % to -8.5 % | 5.2 % | 100.0 % |
| views-2 (target) | bytes | 5 | -6.4 % | -8.5 % to -5.4 % | 4.0 % | 100.0 % |
| views-20 (target) | bytes | 5 | -4.9 % | -5.5 % to -4.7 % | 0.5 % | 100.0 % |
| views-100 (target) | bytes | 5 | -2.3 % | -2.9 % to -1.4 % | 0.4 % | 100.0 % |
| views-2~slots | p50 | 5 | -45.7 % | -47.0 % to -45.2 % | 5.2 % | 100.0 % |
| views-20~slots | p50 | 5 | -46.2 % | -47.0 % to -44.4 % | 8.3 % | 100.0 % |
| views-100~slots | p50 | 5 | -46.1 % | -46.4 % to -45.5 % | 3.3 % | 100.0 % |

- Rule, p50: not adopted. the gain is not larger than the difference of identical sources; targeted median gain 5.4 %, identical sources 12.2 %, 82.9 % of 35 targeted trials improved.
- Rule, bytes: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 5.7 %, identical sources 2.3 %, 100.0 % of 20 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (43 compared): none.
- Decision: adopted (bytes).
- **Adopted** on bytes. The `~slots` cells take 46 % less time; at p50 the targeted median gain stays inside the identical-source difference.

### select-walk: (4) scan descriptor in the walk that renders the select items

- Files: `results/select-walk.json`, `results/select-walk.more.json`, `diagnostics/select-walk.json`.
- Change: `runSelect` let the compiler collect the slots while rendering the items and built the shape from them; compounds, derived tables, scalar subqueries and `compileQuery` kept `querySlots`.
- Stage share: After (3) scan preparation still takes 0.009 of 0.215 ms (4 %) of `views-2`, so it was tried.
- Environment: load limit 5; load average 3.26 at the start and 3.06 at the end, swap used 10,356 MB and 10,164 MB. `select-walk.json` trials started at 3.1 to 4.3 and ended at up to 4.3, discarded none; `select-walk.more.json` trials started at 3.3 to 4.1 and ended at up to 4.1, discarded none.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| pk (target) | p50 | 10 | -1.9 % | -10.8 % to +0.5 % | 15.1 % | 80.0 % |
| views-2 (target) | p50 | 10 | -1.6 % | -11.9 % to +0.4 % | 13.3 % | 80.0 % |
| views-20 (target) | p50 | 10 | -1.3 % | -8.2 % to +8.7 % | 4.4 % | 60.0 % |
| views-100 (target) | p50 | 10 | -0.8 % | -3.0 % to +2.9 % | 11.0 % | 70.0 % |
| pk (target) | bytes | 10 | -1.9 % | -8.2 % to +2.2 % | 5.2 % | 60.0 % |
| views-2 (target) | bytes | 10 | -1.5 % | -3.0 % to +0.0 % | 4.0 % | 90.0 % |
| views-20 (target) | bytes | 10 | -1.2 % | -2.4 % to -0.1 % | 0.5 % | 100.0 % |
| views-100 (target) | bytes | 10 | -1.4 % | -2.6 % to -0.1 % | 0.4 % | 100.0 % |
| pk~prebuilt | p50 | 5 | -1.5 % | -8.6 % to +1.0 % | 3.7 % | 80.0 % |
| views-2~prebuilt | p50 | 5 | -7.8 % | -10.9 % to +2.9 % | 7.9 % | 80.0 % |
| views-20~prebuilt | p50 | 5 | +1.3 % | -9.5 % to +3.2 % | 7.7 % | 40.0 % |
| views-100~prebuilt | p50 | 5 | +0.1 % | -3.1 % to +1.8 % | 6.5 % | 40.0 % |

- Rule, p50: not adopted. the gain is not larger than the difference of identical sources; targeted median gain 1.4 %, identical sources 12.2 %, 72.5 % of 40 targeted trials improved.
- Rule, bytes: not adopted. the gain is not larger than the difference of identical sources; targeted median gain 1.4 %, identical sources 2.3 %, 87.5 % of 40 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (44 compared): none.
- Decision: not adopted.
- **Not adopted, withdrawn.** The walk over two to four columns is too cheap for its repetition to matter. `adapters/jsvm/dbx.ts`, `ast/sql.ts` and `compiler/sql.ts` were restored from the `before` snapshot.

### select-renderer: further candidate: renderer as a class

- Files: `results/select-renderer.json`, `results/select-renderer.more.json`, `diagnostics/select-renderer.json`.
- Change: `renderer()` in `compiler/sql.ts` became the class `Renderer`, so a compile creates one object instead of one closure per rendering function. No loop replaced a `map().join()`.
- Stage share: New data against the rejection of `perf2-compile`: a probe that created four extra renderers per `pk` query added 48.5 KB and 0.016 ms, so one costs about 12 of 93 KB (13 %) and 0.004 of 0.078 ms. `perf2-compile` changed the loops too, was timed with a 1 ms clock and had no allocation figure. The probe was a short run (4 timing trials, 2 GC trials) and its files are not kept.
- Environment: load limit 5; load average 3.28 at the start and 4.56 at the end, swap used 9,988 MB and 9,732 MB. `select-renderer.json` trials started at 3.1 to 4.6 and ended at up to 4.6, discarded none; `select-renderer.more.json` trials started at 4.1 to 4.6 and ended at up to 4.6, discarded none.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| pk (target) | p50 | 10 | -2.9 % | -11.9 % to +2.6 % | 15.1 % | 90.0 % |
| views-2 (target) | p50 | 10 | -1.7 % | -3.4 % to +10.7 % | 13.3 % | 90.0 % |
| views-20 (target) | p50 | 10 | +2.5 % | -7.9 % to +6.2 % | 4.4 % | 40.0 % |
| views-100 (target) | p50 | 10 | +0.0 % | -5.7 % to +2.3 % | 11.0 % | 50.0 % |
| pk (target) | bytes | 5 | -11.0 % | -14.0 % to -8.3 % | 5.2 % | 100.0 % |
| views-2 (target) | bytes | 5 | -7.3 % | -8.1 % to -5.2 % | 4.0 % | 100.0 % |
| views-20 (target) | bytes | 5 | -5.6 % | -8.0 % to -3.9 % | 0.5 % | 100.0 % |
| views-100 (target) | bytes | 5 | -3.6 % | -4.6 % to -1.6 % | 0.4 % | 100.0 % |
| pk~compile | p50 | 5 | -5.4 % | -6.8 % to -3.8 % | 3.0 % | 100.0 % |
| views-2~compile | p50 | 5 | -3.2 % | -6.0 % to -2.1 % | 19.6 % | 100.0 % |
| views-20~compile | p50 | 5 | -2.4 % | -3.3 % to -0.8 % | 2.6 % | 100.0 % |
| views-100~compile | p50 | 5 | -3.2 % | -6.1 % to -2.0 % | 10.0 % | 100.0 % |

- Rule, p50: not adopted. the gain is not larger than the difference of identical sources; targeted median gain 0.9 %, identical sources 12.2 %, 67.5 % of 40 targeted trials improved.
- Rule, bytes: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 6.5 %, identical sources 2.3 %, 100.0 % of 20 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (44 compared): none.
- Decision: adopted (bytes).
- **Adopted** on bytes. p50 shows no effect: `pk` -2.9 %, `views-20` +2.5 %, both inside the identical-source difference. It saves allocation, not time.

### State after the read-path candidates

Adopted: `select-convert-2`, `select-parts`, `select-slots`, `select-renderer`. Not adopted: `select-walk`. KB per operation from
`diagnostics/select-read-path.json` (small scale, 5 trials of 4,000 operations, `GOGC=100`): the source of 56b5ec9 (`before` in the file)
against this tree. e = estimated; builder, compile and conversion are derived from cells as in `select-baseline`.

| | builder | compile | scan preparation | execution | conversion | full, before | full, now | `vanilla-plain` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `views-2` | 149 | 36 | 14 e | 22 e | 3 | 289 | 227 | 45 |
| `views-100` | 182 | 98 | 13 e | 103 | 194 | 840 | 623 | 405 |
| `pk` | 43 | 17 | - | - | - | 117 | 83 | 17 e |

- Compile, scan preparation and conversion are no longer the largest causes. The builder allocates about two thirds of what `views-2` allocates
  now and is the subject of the next candidates. No further read-path candidate was started, because no remaining stage in the compiler, the slot
  analysis or the conversion names a cost of that size.
- Last timing run with every fixture (`select-renderer.json`, small scale, 5 trials): `views-100` is 0.180 ms over `vanilla-plain` at p50 and
  0.508 ms at the individual p95. This is not the budget verdict, which needs the final run at both scales.

## Select builder candidates

Judged like the read-path candidates, each against its own `before` snapshot and vanilla. Written down before the first candidate run:

- Every candidate here removes objects allocated per chained call, so it is judged by p50 and by measured bytes per operation and adopted if one
  of the two adopts it. A p50 slowdown of another fixture that a rerun repeats rejects it under both. (This list also
  named a slower target as a rejection. The adoption rule has no such condition, so it was dropped; no target of a builder candidate was slower.)
- Timing and bytes are measured as for the read-path candidates. Targets: `pk`, `rows-1-narrow`, `views-2` and `views-100`; the `~chain` cells show
  the builder alone and decide nothing.
- The identical-source difference in bytes of `rows-1-narrow` comes from `diagnostics/select-baseline-rows-1.json` (56b5ec9 twice), that of `pk`
  from `diagnostics/select-baseline-reads.json`.

### select-builder: (1) one object per builder, target on a shared prototype

- Files: `results/select-builder.json`, `results/select-builder.more.json`, `diagnostics/select-builder.json`.
- Change: Every builder of the DSL and of `createDbx` is one literal with its methods as prototype instead of an object copied from a temporary one. The selects of one `createDbx` call inherit their target from one frozen prototype object of that call, so `query` is their only own member; the symbol property with `$dbx`, which nothing read, is gone. A short probe compared the literal with `Object.create` plus an assignment: same bytes, slightly faster. Compounds use the same literal but keep their target as a symbol property; no fixture runs a compound, so that part has no figure of its own.
- Stage share: The builder is 149 of 227 KB (66 %) of `views-2` in `diagnostics/select-read-path.json`.
- Environment: load limit 5; load average 4.48 at the start and 4.16 at the end, swap used 9,253 MB and 9,090 MB. `select-builder.json` trials started at 3.3 to 4.9 and ended at up to 4.4, discarded none; `select-builder.more.json` trials started at 3.9 to 4.4 and ended at up to 4.4, discarded none.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| pk (target) | p50 | 10 | -4.0 % | -6.0 % to -1.1 % | 15.1 % | 100.0 % |
| rows-1-narrow (target) | p50 | 5 | -6.1 % | -7.4 % to -4.0 % | 3.3 % | 100.0 % |
| views-2 (target) | p50 | 10 | -6.2 % | -26.7 % to -3.4 % | 13.3 % | 100.0 % |
| views-100 (target) | p50 | 10 | -1.5 % | -11.7 % to +0.3 % | 11.0 % | 90.0 % |
| pk (target) | bytes | 10 | -4.1 % | -10.3 % to -0.1 % | 5.2 % | 100.0 % |
| rows-1-narrow (target) | bytes | 10 | -8.3 % | -11.1 % to -6.5 % | 5.9 % | 100.0 % |
| views-2 (target) | bytes | 10 | -6.8 % | -8.9 % to -5.3 % | 4.0 % | 100.0 % |
| views-100 (target) | bytes | 10 | -2.7 % | -3.9 % to -1.9 % | 0.4 % | 100.0 % |
| pk~chain | p50 | 5 | -8.7 % | -10.0 % to -7.3 % | 1.9 % | 100.0 % |
| views-2~chain | p50 | 5 | -9.0 % | -10.7 % to -8.2 % | 2.0 % | 100.0 % |
| views-100~chain | p50 | 5 | -4.6 % | -12.6 % to +5.7 % | 8.2 % | 60.0 % |

- Rule, p50: not adopted. the gain is not larger than the difference of identical sources; targeted median gain 5.0 %, identical sources 12.2 %, 97.1 % of 35 targeted trials improved.
- Rule, bytes: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 5.5 %, identical sources 4.6 %, 100.0 % of 40 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (43 compared): none.
- Decision: adopted (bytes).
- **Adopted on bytes, then replaced by `select-builder-2`.** At p50 the targeted median gain stays inside the identical-source difference; only `rows-1-narrow` (-6.1 %) exceeds its own, and the `~chain` cells of `pk` and `views-2` take 9 % less time. This run held neither `adapter-dbx` nor `insert~chain`. The first final run did: the prototype that every `createDbx` call creates and freezes made `adapter-dbx` about 14 % and `insert~chain` 3 to 4 % slower than in 56b5ec9, in every trial at both scales.

### select-transition: (2) node transitions without a patch object

- Files: `results/select-transition.json`, `results/select-transition.more.json`, `results/select-transition.rerun.json`, `diagnostics/select-transition.json`.
- Change: A chained call of a select copies its node with every member named (`copySelectNode`), sets the changed member and freezes the copy. `where` and `having` take the node of the new condition directly while the current one is empty; otherwise `and()` decides as before. A short probe compared the named copy with `Object.assign({}, node)`: it saved about twice as much. Compounds keep `patchNode`, because no fixture measures one.
- Stage share: The chain still allocates 130 of 208 KB (62 %) of `views-2` after (1).
- Environment: load limit 5; load average 2.98 at the start and 4.40 at the end, swap used 9,126 MB and 9,210 MB. `select-transition.json` trials started at 2.9 to 4.7 and ended at up to 4.7, discarded none; `select-transition.more.json` trials started at 3.4 to 4.0 and ended at up to 4.0, discarded none; `select-transition.rerun.json` trials started at 4.3 to 4.8 and ended at up to 5.4, discarded none.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| pk (target) | p50 | 10 | -3.7 % | -9.9 % to +1.0 % | 15.1 % | 90.0 % |
| rows-1-narrow (target) | p50 | 5 | -6.1 % | -7.7 % to -4.6 % | 3.3 % | 100.0 % |
| views-2 (target) | p50 | 10 | -3.6 % | -6.4 % to +7.7 % | 13.3 % | 90.0 % |
| views-100 (target) | p50 | 10 | -0.7 % | -2.8 % to +1.3 % | 11.0 % | 80.0 % |
| pk (target) | bytes | 10 | -3.3 % | -9.6 % to +1.2 % | 5.2 % | 90.0 % |
| rows-1-narrow (target) | bytes | 10 | -7.0 % | -11.0 % to -4.5 % | 5.9 % | 100.0 % |
| views-2 (target) | bytes | 10 | -6.3 % | -7.3 % to -4.8 % | 4.0 % | 100.0 % |
| views-100 (target) | bytes | 10 | -1.8 % | -3.6 % to -1.0 % | 0.4 % | 100.0 % |
| pk~chain | p50 | 5 | -8.4 % | -10.1 % to -7.8 % | 1.9 % | 100.0 % |
| views-2~chain | p50 | 5 | -9.1 % | -12.6 % to -6.8 % | 2.0 % | 100.0 % |
| views-100~chain | p50 | 5 | -0.6 % | -3.4 % to +6.1 % | 8.2 % | 60.0 % |

- Rule, p50: not adopted. the gain is not larger than the difference of identical sources; targeted median gain 3.7 %, identical sources 12.2 %, 88.6 % of 35 targeted trials improved.
- Rule, bytes: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 4.8 %, identical sources 4.6 %, 97.5 % of 40 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (43 compared): `rows-100-wide` +4.2 % (identical 3.1 %, not repeated by the rerun).
- Decision: adopted (bytes).
- **Adopted** on bytes, by a narrow margin: 4.8 % against 4.6 %. At p50 the gain stays inside the identical-source difference; the `~chain` cells of `pk` and `views-2` take 8 to 9 % less time.

### Deferred `.query`: (3) evaluated, not adopted, no run

The DSL builder behind `.query` would be created at the first read instead of at the chained call.

- `.query` must be the identical frozen object on every read and an own enumerable key of a frozen builder. A data property has to hold its object
  when the builder is frozen, which is today's behaviour. A getter can be an own enumerable key, but returns the same object twice only if the
  first one is stored somewhere: in a variable of its closure, on the prototype or in a `WeakMap`. Each of these is mutable state attached to a
  builder, which this work does not allow. A getter without storage returns a new object per read.
- The possible gain is small: creating the DSL builder once more per chained call added 4 KB to the 122 KB of `views-2~chain` (3 %, probe below), and
  a getter would allocate a function per builder instead.
- **Not adopted.** The property stays created at the chained call.

### select-lists: further candidate: lists of a chain built once

- Files: `results/select-lists.json`, `results/select-lists.more.json`, `diagnostics/select-lists.json`.
- Change: `select()` collects the output keys and the item nodes in one pass into two arrays, instead of a `Set`, a mapped array and a copy of it. A new select shares one frozen empty list, built at module load, for its joins, groups and sorts. `groupBy` and `orderBy` append to one copy of the list instead of spreading a mapped one.
- Stage share: New data: a probe ran single steps of the chain twice (5 GC trials, files not kept). Of the 122 KB of `views-2~chain`, starting the two selects up to `from()` takes 25 KB (20 %), copying nodes 16, creating conditions 14, the two `in()` nodes 8, appending to lists 7, the DSL builders 4 and the sorts 2. The start and the lists are the largest part without a contract on its objects.
- Environment: load limit 5; load average 4.78 at the start and 4.29 at the end, swap used 9,170 MB and 9,103 MB. `select-lists.json` trials started at 3.2 to 4.9 and ended at up to 4.9, discarded none; `select-lists.more.json` trials started at 3.6 to 4.3 and ended at up to 4.3, discarded none.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| pk (target) | p50 | 10 | -1.5 % | -11.3 % to +9.3 % | 15.1 % | 70.0 % |
| rows-1-narrow (target) | p50 | 10 | -5.5 % | -10.9 % to +1.5 % | 3.3 % | 90.0 % |
| views-2 (target) | p50 | 10 | -1.8 % | -4.7 % to +11.5 % | 13.3 % | 80.0 % |
| views-100 (target) | p50 | 10 | -0.1 % | -3.7 % to +1.3 % | 11.0 % | 50.0 % |
| pk (target) | bytes | 10 | -5.4 % | -10.1 % to +0.6 % | 5.2 % | 90.0 % |
| rows-1-narrow (target) | bytes | 10 | -5.4 % | -9.6 % to -3.0 % | 5.9 % | 100.0 % |
| views-2 (target) | bytes | 10 | -6.4 % | -8.1 % to -4.6 % | 4.0 % | 100.0 % |
| views-100 (target) | bytes | 10 | -2.5 % | -3.4 % to -0.6 % | 0.4 % | 100.0 % |
| pk~chain | p50 | 5 | -5.0 % | -6.2 % to -2.1 % | 1.9 % | 100.0 % |
| views-2~chain | p50 | 5 | -6.7 % | -7.3 % to -5.5 % | 2.0 % | 100.0 % |
| views-100~chain | p50 | 5 | -4.8 % | -6.6 % to +2.1 % | 8.2 % | 80.0 % |

- Rule, p50: not adopted. the gain is not larger than the difference of identical sources; targeted median gain 1.6 %, identical sources 12.2 %, 72.5 % of 40 targeted trials improved.
- Rule, bytes: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 5.4 %, identical sources 4.6 %, 97.5 % of 40 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (43 compared): none.
- Decision: adopted (bytes).
- **Adopted** on bytes. At p50 the gain stays inside the identical-source difference; the `~chain` cells take 5 to 7 % less time.

### select-builder-2: (1) one object per builder, target on each select

- Files: `results/select-builder-2.json`, `results/select-builder-2.more.json`, `diagnostics/select-builder-2.json`.
- Change: Every select of `createDbx` is one frozen literal that carries its target under the symbol, as compounds already do, and `createDbx` creates no prototype object per call. The DSL builders keep the literal of `select-builder`, and the unread symbol property with `$dbx` stays gone. `before` is the source before `select-builder`, and `worktree` in these files is that source with this one change, so the gains of `select-transition` and `select-lists` are not counted here. `adapters/jsvm/dbx.ts` is identical to the final source.
- Stage share: As for `select-builder`. New data: the slowdown of `adapter-dbx` and `insert~chain` in the first final run. Both cells are part of this run.
- Environment: load limit 5; load average 2.00 at the start and 3.10 at the end, swap used 8,842 MB and 8,810 MB. `select-builder-2.json` trials started at 1.8 to 2.9 and ended at up to 2.9, discarded none; `select-builder-2.more.json` trials started at 2.5 to 3.0 and ended at up to 3.1, discarded none.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| pk (target) | p50 | 10 | -4.1 % | -6.6 % to -2.8 % | 15.1 % | 100.0 % |
| rows-1-narrow (target) | p50 | 5 | -6.8 % | -7.5 % to -5.8 % | 3.3 % | 100.0 % |
| views-2 (target) | p50 | 10 | -5.0 % | -5.9 % to -3.5 % | 13.3 % | 100.0 % |
| views-100 (target) | p50 | 10 | -1.0 % | -3.9 % to +9.7 % | 11.0 % | 80.0 % |
| pk (target) | bytes | 10 | -4.0 % | -10.3 % to +0.8 % | 5.2 % | 90.0 % |
| rows-1-narrow (target) | bytes | 10 | -10.0 % | -11.5 % to -6.9 % | 5.9 % | 100.0 % |
| views-2 (target) | bytes | 10 | -6.6 % | -7.7 % to -4.8 % | 4.0 % | 100.0 % |
| views-100 (target) | bytes | 10 | -2.3 % | -3.7 % to -0.4 % | 0.4 % | 100.0 % |
| adapter-dbx | p50 | 5 | +1.4 % | -1.4 % to +1.6 % | 2.2 % | 40.0 % |
| pk~chain | p50 | 5 | -10.0 % | -10.4 % to -9.9 % | 1.9 % | 100.0 % |
| views-2~chain | p50 | 5 | -9.1 % | -9.4 % to -8.6 % | 2.0 % | 100.0 % |
| insert~chain | p50 | 5 | +0.2 % | -0.4 % to +1.0 % | 2.8 % | 40.0 % |

- Rule, p50: not adopted. the gain is not larger than the difference of identical sources; targeted median gain 4.5 %, identical sources 12.2 %, 94.3 % of 35 targeted trials improved.
- Rule, bytes: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 5.3 %, identical sources 4.6 %, 97.5 % of 40 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (44 compared): none.
- Decision: adopted (bytes).
- **Adopted** on bytes, in place of `select-builder`. At p50 the targeted median gain stays inside the identical-source difference; the `~chain` cells of `pk` and `views-2` take 9 to 10 % less time. `adapter-dbx` (+1.4 %) and `insert~chain` (+0.2 %) no longer differ from the source before the change by more than identical sources do.

### State after the builder candidates

Adopted: `select-builder-2` (in place of `select-builder`), `select-transition`, `select-lists`. Not adopted: deferred `.query`. The table and the
notes below were recorded with the first form of `select-builder`; the final record below holds the current source. KB per operation from
`diagnostics/select-builder-path.json` (small scale, 5 trials of 4,000 operations, `GOGC=100`): the source before these candidates (`before` in
the file) against this tree. e = estimated; builder, compile and conversion are derived from cells as in `select-baseline`.

| | builder | compile | scan preparation | execution | conversion | full, before | full, now | `vanilla-plain` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `views-2` | 108 | 36 | 12 e | 21 e | 4 | 226 | 186 | 43 |
| `views-100` | 139 | 100 | 13 e | 103 | 188 | 611 | 571 | 404 |
| `pk` | 31 | 16 | - | - | - | 83 | 70 | 17 e |
| `rows-1-narrow` | - | - | - | - | - | 98 | 76 | 17 e |

- The three changes together save 38 of 147 KB (26 %) of `views-2~chain`. Each one alone is close to the identical-source difference in bytes, the
  sum is not: -15 % for `pk`, -22 % for `rows-1-narrow`, -18 % for `views-2` and -7 % for `views-100`.
- The builder is still the largest cause in `views-2`. What is left there is fixed by contract (one frozen node and one frozen builder pair per
  chained call, conditions with their own `and`, `or` and `not`) or too small to show: the `in()` nodes take 8 KB in all and occur in no `pk` or
  `rows-1-narrow`. So the second possible further candidate was not started.
- Last timing run with every fixture (`select-lists.json`, small scale, 5 trials): `views-100` is 0.149 ms over `vanilla-plain` at p50 and 0.402 ms
  at the individual p95, `views-2` 0.123 and 0.199 ms. This is not the budget verdict, which needs the final run at both scales.

## select-final (after the select work)

`results/select-final.json` and `diagnostics/select-final.json` compare the source of 56b5ec9 (`baseline`) with the final source (`worktree`), which
holds the seven adopted changes above (`select-convert-2`, `select-parts`, `select-slots`, `select-renderer`, `select-builder-2`, `select-transition`,
`select-lists`), and with both hand-written variants in the same trials. Both files replace a first final run, made with `select-builder` instead of
`select-builder-2`. That run showed `adapter-dbx` and `insert~chain` slower than 56b5ec9, which its text did not say, because its lists left out the
stage cells.

- Command: `npm run perf -- --name select-final --variants baseline=git:56b5ec9,worktree,vanilla-native,vanilla-plain --sample-ms 5 --max-load 5`,
  finished in one go. Every fixture, both scales, 5 paired trials of 200 samples and 200 individual executions, timing protocol 2, Go's default GC
  setting (`GOGC` unset). The options are those of `select-baseline`.
- Load limit: 5. Every trial started at 2.2 to 3.9 and ended at 2.2 to 3.9. Other programs of the user kept running. No test, build or benchmark of
  this work did; the candidate command was run once, for about a second, between the first and
  second small-scale trial or at the start of the second.
- Load average at the start 2.85, at the end 2.70. Swap used at the start 8,810 MB, at the end 8,553 MB of 10,240 MB.
- Discarded trials: none.
- GC record: afterwards, small scale, 5 trials of 4,000 operations per cell, every fixture and the stage cells of the views fixtures.
- Re-measured `~slots` cells: as in `select-baseline`, the four `~slots` cells of both files were measured again after the cell was corrected to
  look up the helpers once per query (`npm run perf -- --name select-final-slots --into select-final.json --fixtures views-2~slots,views-20~slots,views-100~slots,views-100-json~slots
  --variants baseline=git:56b5ec9,worktree,vanilla-native,vanilla-plain --sample-ms 5 --max-load 5 --cold-fixtures ""`, then `npm run gc -w tests/perf -- --name select-final-slots --into select-final.json`
  with the same fixtures and variants). The package source is the one of the first run: the bundles of `baseline` and `worktree` grew by the same 1,239 bytes, which is the
  corrected cell. Load limit 5; every trial started at 4.1 to 5.0 and ended at 4.1 to 8.4 (other work of the user began during the fifth small-scale trial; the vanilla-only busy test did not flag it); no trial
  was discarded. The other cells and the derived conversion mix two runs as in `select-baseline`. The scan preparation of `worktree` is 0.010 ms instead of 0.008 ms,
  its conversion 0.002 to 0.003 ms lower, and the figures of the residual cost below are those of the re-measured file.

<!-- select-report:begin (generated by npm run report -w tests/perf; do not edit) -->

Generated from `results/select-final.json` (created 2026-12-11T03:32:40.242Z, protocol 2, 5 paired trials of 200 samples and
200 individual executions), `diagnostics/select-final.json` (5 trials of 4,000 operations, `GOGC=100`) and, for the difference of identical
sources, `results/select-baseline.json`. `baseline` is the source of commit 56b5ec9, `worktree` the final source. Times are ms per operation. p50 is a
percentile of batch means, individual p95 one of single executions. Overhead is over `vanilla-plain`. Cells with several figures
list them as baseline / worktree / vanilla-plain, or baseline / worktree for an overhead.
Trials repeated because vanilla-plain itself was slowed by the machine: none.

#### Budget verdict

| target for `views-100` | scale | overhead, baseline | overhead, worktree | limit | verdict |
|---|---|---:|---:|---:|---|
| p50 | small | 0.272 | 0.128 | 0.200 | met |
| individual p95 | small | 0.578 | 0.350 | 0.500 | met |
| p50 | large | 0.264 | 0.131 | 0.200 | met |
| individual p95 | large | 0.671 | 0.315 | 0.500 | met |

All targets met.

#### Regression check against the baseline source

Median paired change; a slowdown larger than the largest difference of two identical sources in one trial is a regression.

| fixture | scale | p50 change (trial range) | identical sources | individual p95 change (trial range) | identical sources | verdict |
|---|---|---:|---:|---:|---:|---|
| bulk-insert-bind | small | +0.8 % (-5.2 % to +1.2 %) | 6.5 % | -11.8 % (-13.4 % to +7.4 %) | 31.4 % | no regression |
| json-rows-insert-7 | small | -3.7 % (-5.8 % to -2.2 %) | 9.7 % | +9.3 % (-0.6 % to +12.6 %) | 23.6 % | no regression |
| in-100 | small | -13.4 % (-17.7 % to -11.1 %) | 5.4 % | -35.4 % (-39.4 % to -29.6 %) | 14.7 % | no regression |
| bulk-insert-bind | large | -0.5 % (-4.7 % to +0.8 %) | 7.5 % | +9.5 % (-31.5 % to +15.5 %) | 61.5 % | no regression |
| json-rows-insert-7 | large | -2.0 % (-3.6 % to -1.2 %) | 5.1 % | -12.6 % (-24.1 % to -0.7 %) | 24.7 % | no regression |
| in-100 | large | -12.9 % (-14.9 % to -11.5 %) | 8.5 % | -13.7 % (-27.4 % to -11.1 %) | 6.4 % | no regression |

Every fixture at p50, stage cells included, small scale, beyond the difference of identical sources (in brackets). Slower, a regression: none.
Faster: in-100 -13.4 % (5.4 %), pk -23.8 % (15.1 %), pk-vary -23.0 % (11.6 %), shape-vary -23.2 % (8.0 %), in-1 -23.0 % (13.0 %), in-2 -21.9 % (10.6 %), in-20 -23.1 % (9.5 %), rows-1-narrow -25.4 % (3.3 %), rows-10-narrow -23.2 % (14.3 %), rows-100-narrow -20.1 % (9.2 %), rows-1-wide -25.8 % (5.7 %), rows-10-wide -21.7 % (9.9 %), rows-100-wide -10.3 % (3.1 %), nullable -19.1 % (5.1 %), left-join -17.4 % (12.4 %), aggregate -21.9 % (21.5 %), raw-condition -13.2 % (7.9 %), keyset -16.1 % (10.3 %), keyset-bounded -16.0 % (8.9 %), derived-count -17.3 % (14.2 %), cross-join -21.0 % (4.5 %), partial-index -20.4 % (11.8 %), insert -4.2 % (4.0 %), dbx-exp -5.2 % (5.0 %), detail -17.6 % (3.4 %), views-2 -21.4 % (13.3 %), views-20 -23.4 % (4.4 %), views-100 -17.4 % (11.0 %), views-100-json -19.2 % (10.9 %), verify -22.5 % (2.7 %), asset-patch -15.5 % (1.7 %), claim -14.5 % (13.2 %), pk~chain -21.5 % (1.9 %), pk~compile -31.1 % (3.0 %), pk~prebuilt -31.4 % (3.7 %), rows-100-wide~chain -18.5 % (1.2 %), rows-100-wide~compile -21.5 % (5.0 %), rows-100-wide~prebuilt -12.4 % (9.1 %), views-2~chain -23.3 % (2.0 %), views-2~compile -27.9 % (19.6 %), views-2~slots -42.9 % (5.2 %), views-2~prebuilt -27.9 % (7.9 %), views-20~chain -18.6 % (4.1 %), views-20~compile -23.1 % (2.6 %), views-20~slots -41.3 % (8.3 %), views-20~prebuilt -23.6 % (7.7 %), views-100~chain -15.5 % (8.2 %), views-100~compile -14.1 % (10.0 %), views-100~prebuilt -14.5 % (6.5 %), views-100~slots -40.2 % (3.3 %), views-100-json~chain -11.8 % (5.9 %), views-100-json~compile -23.7 % (5.6 %), views-100-json~slots -40.2 % (8.7 %), views-100-json~prebuilt -15.3 % (5.9 %), insert~compile -8.5 % (2.8 %).

Every fixture at p50, stage cells included, large scale, beyond the difference of identical sources (in brackets). Slower, a regression: none.
Faster: in-100 -12.9 % (8.5 %), pk -23.8 % (0.7 %), pk-vary -23.2 % (18.8 %), shape-vary -23.4 % (1.6 %), in-1 -23.0 % (2.3 %), in-2 -22.6 % (1.0 %), in-20 -21.6 % (6.5 %), rows-1-narrow -25.6 % (1.2 %), rows-10-narrow -24.0 % (0.7 %), rows-100-narrow -19.3 % (1.2 %), rows-1-wide -23.2 % (3.1 %), rows-10-wide -21.4 % (11.8 %), rows-100-wide -10.0 % (8.0 %), nullable -22.4 % (3.3 %), left-join -19.1 % (3.0 %), aggregate -20.5 % (13.0 %), raw-condition -13.5 % (1.0 %), keyset -16.4 % (15.0 %), keyset-bounded -16.4 % (2.0 %), derived-count -17.8 % (1.9 %), cross-join -20.5 % (6.5 %), partial-index -19.5 % (2.1 %), insert -6.7 % (2.9 %), transaction -5.5 % (3.9 %), dbx-exp -6.5 % (5.4 %), detail -21.9 % (1.9 %), views-2 -21.4 % (12.4 %), views-20 -22.8 % (2.1 %), views-100 -14.8 % (8.0 %), views-100-json -14.7 % (5.0 %), verify -22.7 % (17.1 %), asset-patch -14.9 % (12.0 %), claim -14.1 % (13.0 %), pk~chain -21.7 % (1.7 %), pk~compile -31.5 % (1.1 %), pk~prebuilt -30.8 % (7.6 %), rows-100-wide~chain -17.9 % (2.5 %), rows-100-wide~compile -21.7 % (2.7 %), views-2~chain -23.6 % (1.9 %), views-2~compile -27.6 % (2.0 %), views-2~slots -39.8 % (3.1 %), views-2~prebuilt -27.7 % (3.2 %), views-20~chain -18.6 % (1.2 %), views-20~compile -23.6 % (1.0 %), views-20~slots -41.5 % (21.7 %), views-20~prebuilt -22.4 % (4.6 %), views-100~chain -18.6 % (8.7 %), views-100~compile -14.5 % (8.3 %), views-100~prebuilt -15.5 % (7.4 %), views-100~slots -40.3 % (3.8 %), views-100-json~chain -18.8 % (5.4 %), views-100-json~compile -19.7 % (4.4 %), views-100-json~slots -42.3 % (2.6 %), views-100-json~prebuilt -17.2 % (3.9 %), insert~compile -9.0 % (1.6 %).

#### Every fixture, small scale

| fixture | p50 | p50 overhead | individual p95 | individual p95 overhead | throughput (operations/s) |
|---|---:|---:|---:|---:|---:|
| pk | 0.083 / 0.063 / 0.019 | 0.064 / 0.044 | 0.164 / 0.063 / 0.036 | 0.128 / 0.027 | 12451 / 16440 / 49223 |
| pk-vary | 0.084 / 0.065 / 0.020 | 0.064 / 0.044 | 0.120 / 0.072 / 0.026 | 0.094 / 0.046 | 12336 / 16160 / 47260 |
| shape-vary | 0.079 / 0.060 / 0.018 | 0.060 / 0.042 | 0.104 / 0.090 / 0.036 | 0.068 / 0.054 | 13164 / 17294 / 52193 |
| in-1 | 0.091 / 0.070 / 0.019 | 0.072 / 0.051 | 0.096 / 0.135 / 0.028 | 0.068 / 0.107 | 11291 / 14848 / 48735 |
| in-2 | 0.099 / 0.077 / 0.026 | 0.073 / 0.052 | 0.194 / 0.090 / 0.034 | 0.160 / 0.056 | 10457 / 13540 / 37286 |
| in-20 | 0.171 / 0.132 / 0.082 | 0.090 / 0.050 | 0.301 / 0.153 / 0.088 | 0.213 / 0.065 | 6112 / 7241 / 11611 |
| in-100 | 0.437 / 0.380 / 0.317 | 0.120 / 0.063 | 0.777 / 0.502 / 0.345 | 0.432 / 0.157 | 2259 / 2495 / 3001 |
| rows-1-narrow | 0.090 / 0.067 / 0.020 | 0.070 / 0.048 | 0.175 / 0.073 / 0.036 | 0.139 / 0.037 | 11419 / 15504 / 48636 |
| rows-10-narrow | 0.104 / 0.080 / 0.031 | 0.073 / 0.049 | 0.201 / 0.086 / 0.051 | 0.150 / 0.035 | 9888 / 13147 / 30515 |
| rows-100-narrow | 0.232 / 0.185 / 0.138 | 0.094 / 0.047 | 0.435 / 0.219 / 0.158 | 0.277 / 0.061 | 4448 / 5532 / 6813 |
| rows-1-wide | 0.184 / 0.136 / 0.048 | 0.136 / 0.088 | 0.361 / 0.151 / 0.056 | 0.305 / 0.095 | 5618 / 6991 / 19699 |
| rows-10-wide | 0.246 / 0.193 / 0.112 | 0.134 / 0.081 | 0.341 / 0.225 / 0.122 | 0.219 / 0.103 | 4233 / 4950 / 8398 |
| rows-100-wide | 0.827 / 0.744 / 0.739 | 0.088 / 0.005 | 1.410 / 1.305 / 1.259 | 0.151 / 0.046 | 1255 / 1312 / 1280 |
| nullable | 0.122 / 0.099 / 0.046 | 0.077 / 0.053 | 0.138 / 0.101 / 0.053 | 0.085 / 0.048 | 8500 / 10467 / 20698 |
| left-join | 0.155 / 0.128 / 0.060 | 0.095 / 0.068 | 0.188 / 0.147 / 0.068 | 0.120 / 0.079 | 6765 / 7993 / 15842 |
| aggregate | 0.144 / 0.114 / 0.034 | 0.111 / 0.080 | 0.307 / 0.137 / 0.052 | 0.255 / 0.085 | 7197 / 9181 / 28273 |
| raw-condition | 0.207 / 0.180 / 0.122 | 0.085 / 0.058 | 0.283 / 0.242 / 0.182 | 0.101 / 0.060 | 4655 / 5287 / 8066 |
| keyset | 0.159 / 0.134 / 0.081 | 0.078 / 0.053 | 0.311 / 0.204 / 0.114 | 0.197 / 0.090 | 6496 / 7791 / 12011 |
| keyset-bounded | 0.160 / 0.133 / 0.045 | 0.115 / 0.088 | 0.343 / 0.205 / 0.051 | 0.292 / 0.154 | 6496 / 7798 / 21158 |
| derived-count | 0.215 / 0.178 / 0.069 | 0.146 / 0.109 | 0.407 / 0.273 / 0.074 | 0.333 / 0.199 | 4832 / 5815 / 13903 |
| cross-join | 0.184 / 0.146 / 0.087 | 0.096 / 0.059 | 0.206 / 0.162 / 0.093 | 0.113 / 0.069 | 5689 / 6595 / 10888 |
| partial-index | 0.123 / 0.099 / 0.030 | 0.093 / 0.069 | 0.253 / 0.190 / 0.057 | 0.196 / 0.133 | 8359 / 10537 / 31646 |
| insert | 0.065 / 0.063 / 0.034 | 0.032 / 0.029 | 0.062 / 0.064 / 0.033 | 0.029 / 0.031 | 15197 / 15912 / 29501 |
| update | 0.055 / 0.053 / 0.019 | 0.036 / 0.034 | 0.053 / 0.079 / 0.019 | 0.034 / 0.060 | 18245 / 19148 / 52686 |
| delete | 0.047 / 0.045 / 0.023 | 0.024 / 0.022 | 0.067 / 0.054 / 0.022 | 0.045 / 0.032 | 20953 / 22228 / 43760 |
| bulk-insert-json | 0.308 / 0.308 / 0.159 | 0.149 / 0.150 | 0.530 / 0.530 / 0.159 | 0.371 / 0.371 | 3339 / 3329 / 6527 |
| bulk-insert-bind | 0.306 / 0.310 / 0.227 | 0.080 / 0.083 | 0.587 / 0.509 / 0.380 | 0.207 / 0.129 | 3322 / 3319 / 4517 |
| json-rows-insert-7 | 0.403 / 0.392 / 0.228 | 0.175 / 0.164 | 0.632 / 0.695 / 0.230 | 0.402 / 0.465 | 2565 / 2618 / 4500 |
| json-rows-insert | 0.335 / 0.326 / 0.177 | 0.158 / 0.149 | 0.562 / 0.505 / 0.193 | 0.369 / 0.312 | 3056 / 3126 / 5351 |
| json-rows-update | 0.399 / 0.391 / 0.267 | 0.132 / 0.124 | 0.502 / 0.445 / 0.293 | 0.209 / 0.152 | 2484 / 2534 / 3580 |
| transaction | 0.122 / 0.117 / 0.051 | 0.071 / 0.066 | 0.164 / 0.129 / 0.053 | 0.111 / 0.076 | 8236 / 8540 / 18497 |
| record-create | 0.062 / 0.063 / 0.045 | 0.017 / 0.018 | 0.059 / 0.062 / 0.042 | 0.017 / 0.020 | 15983 / 15907 / 22136 |
| record-update | 0.071 / 0.072 / 0.055 | 0.016 / 0.017 | 0.074 / 0.073 / 0.059 | 0.015 / 0.014 | 13590 / 13520 / 17628 |
| record-save | 0.049 / 0.050 / 0.032 | 0.018 / 0.018 | 0.050 / 0.048 / 0.036 | 0.014 / 0.012 | 20390 / 20412 / 31547 |
| record-sql-read | 0.189 / 0.186 / 0.105 | 0.083 / 0.080 | 0.337 / 0.318 / 0.123 | 0.214 / 0.195 | 5505 / 5611 / 9151 |
| dbx-exp | 0.118 / 0.112 / 0.096 | 0.023 / 0.016 | 0.122 / 0.140 / 0.137 | -0.015 / 0.003 | 8382 / 8572 / 9979 |
| detail | 0.127 / 0.104 / 0.035 | 0.092 / 0.069 | 0.129 / 0.100 / 0.038 | 0.091 / 0.062 | 8195 / 9984 / 27298 |
| views-2 | 0.215 / 0.170 / 0.054 | 0.161 / 0.116 | 0.408 / 0.257 / 0.059 | 0.349 / 0.198 | 4804 / 6160 / 17530 |
| views-20 | 0.343 / 0.263 / 0.153 | 0.189 / 0.110 | 0.610 / 0.372 / 0.165 | 0.445 / 0.207 | 3054 / 3658 / 6183 |
| views-100 | 0.842 / 0.697 / 0.570 | 0.272 / 0.128 | 1.364 / 1.136 / 0.786 | 0.578 / 0.350 | 1224 / 1369 / 1657 |
| views-100-json | 0.757 / 0.611 / 0.471 | 0.286 / 0.140 | 1.245 / 0.817 / 0.504 | 0.741 / 0.313 | 1374 / 1556 / 2043 |
| verify | 0.171 / 0.133 / 0.041 | 0.131 / 0.092 | 0.313 / 0.141 / 0.045 | 0.268 / 0.096 | 6039 / 7843 / 23519 |
| asset-patch | 0.149 / 0.126 / 0.044 | 0.105 / 0.082 | 0.174 / 0.122 / 0.046 | 0.128 / 0.076 | 6876 / 8132 / 21839 |
| claim | 0.156 / 0.133 / 0.044 | 0.112 / 0.089 | 0.285 / 0.153 / 0.044 | 0.241 / 0.109 | 6550 / 7690 / 22346 |

#### Every fixture, large scale

| fixture | p50 | p50 overhead | individual p95 | individual p95 overhead | throughput (operations/s) |
|---|---:|---:|---:|---:|---:|
| pk | 0.083 / 0.064 / 0.019 | 0.064 / 0.044 | 0.115 / 0.066 / 0.037 | 0.078 / 0.029 | 12282 / 16286 / 48350 |
| pk-vary | 0.085 / 0.065 / 0.021 | 0.064 / 0.045 | 0.154 / 0.067 / 0.025 | 0.129 / 0.042 | 12114 / 15862 / 45885 |
| shape-vary | 0.080 / 0.061 / 0.019 | 0.061 / 0.042 | 0.105 / 0.070 / 0.030 | 0.075 / 0.040 | 12927 / 17016 / 49397 |
| in-1 | 0.092 / 0.071 / 0.020 | 0.071 / 0.050 | 0.184 / 0.080 / 0.025 | 0.159 / 0.055 | 11131 / 14604 / 46913 |
| in-2 | 0.100 / 0.078 / 0.026 | 0.074 / 0.052 | 0.194 / 0.083 / 0.048 | 0.146 / 0.035 | 10287 / 13226 / 35656 |
| in-20 | 0.176 / 0.139 / 0.086 | 0.090 / 0.053 | 0.202 / 0.152 / 0.095 | 0.107 / 0.057 | 5910 / 6962 / 11027 |
| in-100 | 0.466 / 0.405 / 0.339 | 0.128 / 0.067 | 0.730 / 0.612 / 0.371 | 0.359 / 0.241 | 2137 / 2353 / 2815 |
| rows-1-narrow | 0.090 / 0.067 / 0.020 | 0.071 / 0.048 | 0.167 / 0.070 / 0.024 | 0.143 / 0.046 | 11300 / 15394 / 47882 |
| rows-10-narrow | 0.105 / 0.080 / 0.032 | 0.073 / 0.048 | 0.186 / 0.092 / 0.041 | 0.145 / 0.051 | 9785 / 13042 / 30081 |
| rows-100-narrow | 0.232 / 0.191 / 0.138 | 0.094 / 0.053 | 0.477 / 0.251 / 0.151 | 0.326 / 0.100 | 4409 / 5429 / 6777 |
| rows-1-wide | 0.185 / 0.141 / 0.049 | 0.137 / 0.092 | 0.316 / 0.160 / 0.056 | 0.260 / 0.104 | 5569 / 6902 / 19465 |
| rows-10-wide | 0.247 / 0.197 / 0.113 | 0.134 / 0.084 | 0.399 / 0.219 / 0.128 | 0.271 / 0.091 | 4203 / 4895 / 8321 |
| rows-100-wide | 0.828 / 0.740 / 0.750 | 0.077 / -0.010 | 1.447 / 1.301 / 1.262 | 0.185 / 0.039 | 1246 / 1296 / 1267 |
| nullable | 0.124 / 0.096 / 0.047 | 0.076 / 0.049 | 0.233 / 0.107 / 0.054 | 0.179 / 0.053 | 8341 / 10297 / 20068 |
| left-join | 0.158 / 0.129 / 0.063 | 0.095 / 0.066 | 0.252 / 0.137 / 0.073 | 0.179 / 0.064 | 6607 / 7814 / 15113 |
| aggregate | 0.143 / 0.116 / 0.035 | 0.108 / 0.081 | 0.290 / 0.178 / 0.043 | 0.247 / 0.135 | 7037 / 9009 / 27216 |
| raw-condition | 0.209 / 0.180 / 0.122 | 0.087 / 0.058 | 0.309 / 0.247 / 0.183 | 0.126 / 0.064 | 4622 / 5268 / 8037 |
| keyset | 0.160 / 0.135 / 0.725 | -0.565 / -0.590 | 0.299 / 0.181 / 1.327 | -1.028 / -1.146 | 6344 / 7649 / 1374 |
| keyset-bounded | 0.161 / 0.135 / 0.046 | 0.115 / 0.089 | 0.315 / 0.257 / 0.053 | 0.262 / 0.204 | 6379 / 7662 / 20409 |
| derived-count | 0.219 / 0.180 / 0.071 | 0.147 / 0.108 | 0.387 / 0.237 / 0.079 | 0.308 / 0.158 | 4734 / 5698 / 13395 |
| cross-join | 0.192 / 0.153 / 0.096 | 0.096 / 0.058 | 0.213 / 0.170 / 0.108 | 0.105 / 0.062 | 5390 / 6226 / 9930 |
| partial-index | 0.126 / 0.100 / 0.031 | 0.095 / 0.069 | 0.229 / 0.192 / 0.036 | 0.193 / 0.156 | 8110 / 10393 / 30603 |
| insert | 0.061 / 0.059 / 0.028 | 0.033 / 0.030 | 0.063 / 0.058 / 0.028 | 0.035 / 0.030 | 15840 / 17193 / 34753 |
| update | 0.056 / 0.053 / 0.019 | 0.036 / 0.034 | 0.099 / 0.065 / 0.026 | 0.073 / 0.039 | 18019 / 19031 / 50637 |
| delete | 0.048 / 0.046 / 0.023 | 0.024 / 0.022 | 0.056 / 0.057 / 0.032 | 0.024 / 0.025 | 20046 / 21196 / 42638 |
| bulk-insert-json | 0.314 / 0.313 / 0.163 | 0.151 / 0.150 | 0.527 / 0.528 / 0.167 | 0.360 / 0.361 | 3284 / 3280 / 6430 |
| bulk-insert-bind | 0.316 / 0.316 / 0.232 | 0.084 / 0.084 | 0.514 / 0.563 / 0.391 | 0.123 / 0.172 | 3269 / 3267 / 4442 |
| json-rows-insert-7 | 0.405 / 0.400 / 0.220 | 0.185 / 0.180 | 0.708 / 0.659 / 0.242 | 0.466 / 0.417 | 2520 / 2575 / 4458 |
| json-rows-insert | 0.343 / 0.334 / 0.184 | 0.159 / 0.150 | 0.588 / 0.513 / 0.204 | 0.384 / 0.309 | 2999 / 3079 / 5283 |
| json-rows-update | 0.397 / 0.387 / 0.281 | 0.116 / 0.106 | 0.454 / 0.434 / 0.304 | 0.150 / 0.130 | 2432 / 2492 / 3512 |
| transaction | 0.119 / 0.113 / 0.047 | 0.073 / 0.066 | 0.187 / 0.124 / 0.054 | 0.133 / 0.070 | 8490 / 8926 / 21073 |
| record-create | 0.054 / 0.053 / 0.035 | 0.019 / 0.018 | 0.056 / 0.060 / 0.039 | 0.017 / 0.021 | 19162 / 19171 / 29115 |
| record-update | 0.074 / 0.075 / 0.057 | 0.017 / 0.018 | 0.085 / 0.103 / 0.065 | 0.020 / 0.038 | 13120 / 13179 / 17201 |
| record-save | 0.052 / 0.052 / 0.033 | 0.019 / 0.018 | 0.054 / 0.058 / 0.036 | 0.018 / 0.022 | 19523 / 19453 / 29449 |
| record-sql-read | 0.195 / 0.192 / 0.110 | 0.084 / 0.082 | 0.350 / 0.326 / 0.126 | 0.224 / 0.200 | 5313 / 5393 / 8686 |
| dbx-exp | 0.117 / 0.112 / 0.092 | 0.025 / 0.019 | 0.123 / 0.117 / 0.098 | 0.025 / 0.019 | 8728 / 8933 / 10559 |
| detail | 0.130 / 0.102 / 0.037 | 0.093 / 0.065 | 0.167 / 0.107 / 0.046 | 0.121 / 0.061 | 8004 / 9689 / 26342 |
| views-2 | 0.221 / 0.174 / 0.058 | 0.164 / 0.116 | 0.418 / 0.188 / 0.066 | 0.352 / 0.122 | 4728 / 6004 / 16678 |
| views-20 | 0.355 / 0.275 / 0.165 | 0.190 / 0.110 | 0.600 / 0.399 / 0.179 | 0.421 / 0.220 | 2942 / 3512 / 5860 |
| views-100 | 0.873 / 0.740 / 0.610 | 0.264 / 0.131 | 1.503 / 1.147 / 0.832 | 0.671 / 0.315 | 1156 / 1287 / 1572 |
| views-100-json | 0.755 / 0.656 / 0.508 | 0.246 / 0.148 | 1.322 / 0.821 / 0.564 | 0.758 / 0.257 | 1294 / 1466 / 1909 |
| verify | 0.172 / 0.136 / 0.043 | 0.129 / 0.093 | 0.351 / 0.152 / 0.047 | 0.304 / 0.105 | 5930 / 7659 / 22574 |
| asset-patch | 0.155 / 0.134 / 0.050 | 0.105 / 0.084 | 0.192 / 0.133 / 0.056 | 0.136 / 0.077 | 6446 / 7512 / 18045 |
| claim | 0.176 / 0.153 / 0.064 | 0.112 / 0.089 | 0.233 / 0.165 / 0.071 | 0.162 / 0.094 | 5746 / 6477 / 14889 |

#### Stages, small scale (ms, p50)

| fixture | variant | builder | compile | scan preparation | execution | conversion | full |
|---|---|---:|---:|---:|---:|---:|---:|
| views-2 | baseline | 0.085 | 0.051 | 0.017 | 0.037 | 0.011 | 0.215 |
| views-2 | worktree | 0.065 | 0.032 | 0.010 | 0.037 | 0.005 | 0.170 |
| views-20 | baseline | 0.097 | 0.060 | 0.017 | 0.085 | 0.055 | 0.343 |
| views-20 | worktree | 0.077 | 0.041 | 0.010 | 0.085 | 0.030 | 0.263 |
| views-100 | baseline | 0.142 | 0.094 | 0.017 | 0.298 | 0.214 | 0.842 |
| views-100 | worktree | 0.115 | 0.081 | 0.010 | 0.298 | 0.140 | 0.697 |
| views-100-json | baseline | 0.158 | 0.052 | 0.017 | 0.243 | 0.195 | 0.757 |
| views-100-json | worktree | 0.132 | 0.018 | 0.010 | 0.243 | 0.159 | 0.611 |

| cost of the query pair over 2, 20 and 100 ids | variant | builder | compile | scan preparation | execution | conversion | full | vanilla-plain | overhead |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| fixed (ms) | baseline | 0.084 | 0.050 | 0.017 | 0.031 | 0.010 | 0.209 | 0.046 | 0.163 |
| fixed (ms) | worktree | 0.065 | 0.031 | 0.010 | 0.031 | 0.002 | 0.157 | 0.046 | 0.111 |
| per id (us) | baseline | 0.58 | 0.44 | 0.00 | 2.67 | 2.05 | 6.35 | 5.24 | 1.10 |
| per id (us) | worktree | 0.50 | 0.50 | 0.00 | 2.67 | 1.38 | 5.39 | 5.24 | 0.15 |

#### Stages, large scale (ms, p50)

| fixture | variant | builder | compile | scan preparation | execution | conversion | full |
|---|---|---:|---:|---:|---:|---:|---:|
| views-2 | baseline | 0.086 | 0.050 | 0.017 | 0.039 | 0.011 | 0.221 |
| views-2 | worktree | 0.066 | 0.033 | 0.010 | 0.039 | 0.004 | 0.174 |
| views-20 | baseline | 0.099 | 0.062 | 0.017 | 0.089 | 0.052 | 0.355 |
| views-20 | worktree | 0.078 | 0.043 | 0.010 | 0.089 | 0.031 | 0.275 |
| views-100 | baseline | 0.141 | 0.103 | 0.017 | 0.311 | 0.210 | 0.873 |
| views-100 | worktree | 0.108 | 0.094 | 0.010 | 0.311 | 0.135 | 0.740 |
| views-100-json | baseline | 0.163 | 0.048 | 0.018 | 0.253 | 0.224 | 0.755 |
| views-100-json | worktree | 0.123 | 0.037 | 0.010 | 0.252 | 0.151 | 0.656 |

| cost of the query pair over 2, 20 and 100 ids | variant | builder | compile | scan preparation | execution | conversion | full | vanilla-plain | overhead |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| fixed (ms) | baseline | 0.086 | 0.050 | 0.017 | 0.034 | 0.009 | 0.215 | 0.049 | 0.166 |
| fixed (ms) | worktree | 0.067 | 0.031 | 0.010 | 0.034 | 0.003 | 0.161 | 0.049 | 0.112 |
| per id (us) | baseline | 0.56 | 0.53 | 0.00 | 2.77 | 2.02 | 6.60 | 5.61 | 0.99 |
| per id (us) | worktree | 0.41 | 0.63 | 0.00 | 2.78 | 1.33 | 5.79 | 5.61 | 0.18 |

#### Allocation, small scale (KB per operation)

| fixture | baseline | worktree | vanilla-native | vanilla-plain | collections per 1,000 operations, baseline / worktree / vanilla-plain |
|---|---:|---:|---:|---:|---:|
| pk | 115.4 | 71.4 | 16.1 e | 17.6 e | 14.5 / 7.75 / 1.75 |
| pk-vary | 116.8 | 68.9 | 15.4 e | 17.6 e | 12 / 7.25 / 1.75 |
| shape-vary | 113.5 | 69.2 | 15.1 e | 17.3 e | 11.75 / 7.25 / 1.75 |
| in-1 | 130.2 | 79.7 | 15.4 e | 17.6 e | 13.5 / 8.5 / 1.75 |
| in-2 | 134.0 | 81.3 | 15.4 e | 18.7 e | 13.75 / 8.5 / 2 |
| in-20 | 193.9 | 125.5 | 33.4 | 56.2 | 20.25 / 13.25 / 5.75 |
| in-100 | 457.7 | 313.1 | 103.9 | 217.1 | 45.25 / 31.25 / 21.25 |
| rows-1-narrow | 130.9 | 79.3 | 17.3 e | 17.6 e | 13.5 / 8.25 / 1.75 |
| rows-10-narrow | 148.6 | 89.3 | 17.6 e | 28.2 | 15.5 / 9 / 2.75 |
| rows-100-narrow | 335.9 | 194.2 | 30.2 | 130.3 | 33 / 19.25 / 12.75 |
| rows-1-wide | 226.7 | 135.0 | 32.8 | 36.2 | 23.25 / 14 / 3.75 |
| rows-10-wide | 289.2 | 189.9 | 40.8 | 89.2 | 29 / 19 / 9 |
| rows-100-wide | 897.8 | 708.4 | 131.8 | 607.0 | 87 / 68.75 / 58.5 |
| nullable | 155.3 | 98.2 | 22.5 e | 34.2 | 15.75 / 10.25 / 3.5 |
| left-join | 185.7 | 126.3 | 27.6 | 40.8 | 19 / 13 / 4.25 |
| aggregate | 210.6 | 143.1 | 19.6 e | 25.3 | 21 / 14.25 / 2.5 |
| raw-condition | 207.1 | 135.4 | 17.9 e | 38.4 | 20.5 / 13.5 / 3.75 |
| keyset | 233.1 | 162.7 | 19.9 e | 41.0 | 23.5 / 16.5 / 4 |
| keyset-bounded | 233.4 | 163.7 | 14.7 e | 34.8 | 23.5 / 16.5 / 3.75 |
| derived-count | 259.5 | 182.7 | 38.0 | 37.4 | 26.25 / 18.5 / 4 |
| cross-join | 208.6 | 141.7 | 40.3 | 58.2 | 21 / 14.5 / 6 |
| partial-index | 181.7 | 122.5 | 15.1 e | 25.6 | 18.5 / 12.5 / 2.5 |
| insert | 61.2 | 48.6 | 7.7 e | 7.7 e | 6 / 4.75 / 0.75 |
| update | 84.2 | 74.2 | 12.8 e | 12.8 e | 8.25 / 7.25 / 1.25 |
| delete | 66.8 | 56.9 | 13.1 e | 15.7 e | 6.5 / 5.5 / 1.5 |
| bulk-insert-json | 288.4 | 277.2 | 112.5 | 111.0 | 28.75 / 27.75 / 11.25 |
| bulk-insert-bind | 287.2 | 277.2 | 183.7 | 182.9 | 28.5 / 28 / 19.25 |
| json-rows-insert-7 | 367.6 | 342.0 | 102.7 | 102.4 | 35.75 / 33.25 / 10 |
| json-rows-insert | 318.0 | 294.4 | 97.8 | 97.3 | 31 / 28.75 / 9.5 |
| json-rows-update | 280.0 | 252.7 | 71.7 | 73.7 | 27.5 / 24.75 / 7.25 |
| transaction | 140.4 | 117.9 | 26.7 e | 27.0 e | 13.25 / 11 / 2.5 |
| record-create | 55.1 | 55.1 | 21.1 e | 26.2 | 5.25 / 5.5 / 2.5 |
| record-update | 61.8 | 62.6 | 27.3 | 34.7 | 5.75 / 5.75 / 3.25 |
| record-save | 63.3 | 61.3 | 28.2 | 35.5 | 6 / 5.75 / 3.25 |
| record-sql-read | 234.9 | 222.6 | 106.5 | 105.5 | 22.25 / 21 / 10.25 |
| dbx-exp | 127.3 | 114.7 | 91.9 | 90.9 | 12.25 / 11 / 8.75 |
| detail | 166.2 | 109.9 | 21.1 e | 23.6 e | 16 / 10.75 / 2.25 |
| views-2 | 300.3 | 192.5 | 39.5 | 44.6 | 29 / 18.75 / 4.25 |
| views-20 | 415.5 | 272.5 | 72.5 | 114.5 | 40.25 / 26.25 / 11 |
| views-100 | 897.7 | 594.8 | 199.2 | 409.2 | 83 / 56 / 38 |
| views-100-json | 771.0 | 468.6 | 80.0 | 289.0 | 70.5 / 43.25 / 25.75 |
| verify | 242.2 | 150.8 | 34.4 | 36.1 | 23.75 / 14.75 / 3.5 |
| asset-patch | 199.5 | 141.4 | 33.0 | 33.2 | 19.25 / 13.5 / 3 |
| claim | 213.0 | 156.8 | 32.4 | 33.2 | 20.75 / 15.25 / 3 |

| fixture | variant | builder | compile | scan preparation | execution | conversion | full |
|---|---|---:|---:|---:|---:|---:|---:|
| views-2 | baseline | - | 77.0 | 33.6 | 23.0 e | 6.9 e | 300.3 |
| views-2 | worktree | - | 32.2 | 13.2 e | 21.4 e | 9.3 e | 192.5 |
| views-20 | baseline | 164.4 e | 89.8 | 33.6 | 38.4 | 80.2 | 415.5 |
| views-20 | worktree | 120.2 e | 45.7 | 15.4 e | 38.4 | 44.4 e | 272.5 |
| views-100 | baseline | 188.0 e | 137.6 | 33.6 | 103.3 | 398.4 | 897.7 |
| views-100 | worktree | 143.2 e | 93.1 | 15.4 e | 101.7 | 212.3 e | 594.8 |
| views-100-json | baseline | 183.3 e | 75.0 | 35.5 | 43.7 | 396.4 | 771.0 |
| views-100-json | worktree | 140.6 e | 32.0 | 15.4 e | 43.4 | 209.2 e | 468.6 |

e = estimated (fewer than 10 collections in a trial, or derived from such a cell). Builder, compile and conversion are derived from cells in both stage tables.

<!-- select-report:end -->

### Reading the select-final run

- **Both targets for `views-100` are met at both scales.** The p50 overhead is below 0.200 ms in each of the ten trials (0.115 to 0.144 ms).
- The individual p95 varies more. The verdict compares medians over the trials (0.350 and 0.315 ms); trial by trial the overhead is 0.315 to
  0.592 ms at the small scale, with one of five trials above 0.500 ms, and 0.172 to 0.472 ms at the large scale.
- No other fixture exceeds 0.200 ms at p50 or 0.500 ms at the individual p95. `json-rows-insert-7`, which missed the p50 limit in earlier runs, is
  at 0.164 and 0.180 ms, but the baseline source is under it here too (0.175 and 0.185 ms): the change is noise.
- **No fixture and no stage cell is slower than 56b5ec9 at p50** beyond the difference of identical sources. `createDbx` alone (`adapter-dbx`) changes
  by -1.5 to +1.0 % in the ten trials and `insert~chain` by -0.6 to +0.6 %: the slowdown of the first final run is gone.
- `bulk-insert-bind`, `json-rows-insert-7` and `in-100` show no regression; `in-100` is 13 % faster. The threshold is the largest difference of
  identical sources in one trial, and its price is that smaller changes go unreported: below about 11 to 13 % at p50 on the full views fixtures, and
  below 24 to 62 % at the individual p95 of the two inserts.
- `keyset` at the large scale compares different SQL: pb-query adds the outer bound, the hand-written query does not, hence the negative overhead.
  `keyset-bounded` is the equal comparison.

#### Residual cost

- The fixed overhead of the query pair fell from 0.163 to 0.111 ms (small) and from 0.166 to 0.112 ms (large), the overhead per id from 1.10 to
  0.15 us and from 0.99 to 0.18 us.
- What remains is mostly the builder: 0.065 ms of the fixed 0.111 ms, then compile with 0.031 ms and scan preparation with 0.010 ms. The
  hand-written query has no such stages.
- `views-100` allocates 595 KB instead of 898 KB per operation, the hand-written pair 409 KB. The largest part of the difference left is the
  builder (143 KB), then compile (93 KB). The conversion allocates 212 KB against 210 KB in the hand-written query (`vanilla-plain` minus
  `vanilla-native`), so nothing of note is left there.
- Not adopted: `select-walk` (gain inside the difference of identical sources) and deferred `.query` (needs stored mutable state to return one
  object). Adopted by the rule and then replaced by a later form: `select-convert` and `select-builder`. Their entries above hold the figures.

## records (Record write results and Record reads)

Two changes of the JSVM Record adapter: `create` and `update` take `{ returning: "plain" | "native" | "none" }`, and a `createRecords` read of
several records reads the field metadata of a collection once per query. All runs: timing protocol 2, 5 paired trials unless noted, `--sample-ms 5
--max-load 6`, one run at a time with no test or build of this work beside it, except type checks and runs of one unit-test file during
`records-baseline` and `records-cache`. `records-cache-3` is the exception: `--max-load 8`, on a desktop in use. Only that run repeated trials.

| run | variants | scales | load at the start of a trial |
|---|---|---|---|
| `records-baseline` | d41cca8 twice (`baseline`, `worktree`): the difference of identical sources | small, large | 2.9 to 5.9 |
| `records-cache` | `before` (returning only), `worktree` (first form of the cache) | small | 4.0 to 5.9 |
| `records-cache-2`, `.rerun` (10 trials) | `before` (returning only), `worktree` (adopted form) | small | 2.9 to 4.6 |
| `records-final` | `baseline` (d41cca8), `worktree` (`returning` and the adopted cache, keyed by collection id) | small, large | 2.7 to 5.8 |
| `records-cache-3` | `before` (d41cca8), `worktree` (final source: cache keyed by the native collection), five reads only | small, large | 6.4 to 7.9 |

`records-final` was measured before two later changes: the cache key, and the check that rejects unknown write options. Only the reads were measured
again (`records-cache-3`); the write figures below are those of the earlier source. After `records-cache-3` only the static type of the write options
changed; the compiled code is the same.

Every run also holds both hand-written variants. `narrow` is `pf_owners` (5 visible fields), `wide` is `pf_items` (21, with JSON and a multi-value select).

### Reading the records runs

- **`native` and `none` are faster than the plain write of d41cca8 in every trial, at both scales**: 0.015 to 0.020 ms (21 to 34 %) on the narrow
  schema, 0.064 to 0.081 ms (31 to 47 %) on the wide one. They make no conversion call; the one Record call left in `record-save-*` is the check
  that a loaded Record belongs to the collection.
- **Left over hand-written code that returns the same**: 0.001 to 0.021 ms for `native` and `none`. The plain write stays 0.017 to 0.071 ms
  over a hand-written conversion, which knows the fields and reads no metadata.
- The default plain write did not change: no write is slower than d41cca8 beyond the difference of identical sources.
- **Reads of 100 records take 54 to 58 % less time.** The conversion was 7.0 of 7.6 ms on the wide schema: each record read the metadata
  of all fields again, 6,700 calls for 100 records. Now it is 67 calls and 2.6 ms; the hand-written conversion takes 1.8 ms.
- These reads still miss the p50 budget (the larger of 0.200 ms and 10 %): `record-find-100` by 0.238 and 0.250 ms overhead,
  `record-find-100-wide` by 0.869 and 0.822 ms. `record-find-100-select` is at 0.202 and 0.178 ms, on the limit. What is left is the generic
  read of each value.
- A single record gains nothing from the cache. `record-find-1` has 0.05 ms over hand-written code (3.0x and 2.9x): about 0.021 ms builder, 0.007 ms
  compile, the rest adapter creation and conversion. A caller that needs the native Record can use `createRecordSql` (`record-sql-1`, 0.06 ms).
  No new read API was added, because that path exists.
- The figures reported by the consumer project (0.05 / 0.12 ms and 0.20 / 0.38 ms) were not reproduced as such: its schema, hooks and hardware
  are unknown here, and it was not benchmarked again. The ratios of the plain paths here are similar (2.8 to 3.0x for one record, 1.3 to 1.6x for
  a write).

### records-cache: field metadata once per query, first form

`npm run candidate -w tests/perf -- records-cache --targets record-find-100,record-find-100-wide`: targeted median gain 56.9 % (identical sources
8.7 %), 10 of 10 trials improved. `record-save` (+6.1 %) and `record-tx` (+6.4 %) were slower than identical sources differ, and `record-save-wide`
was slower in every trial (+6.8 %, inside the difference). This form also built the field list for a single record, which never reuses it.
Decision: not adopted. The rule leaves it pending; it was replaced by the next form without the rerun.

### records-cache-2: field metadata once per query, adopted form

The list is built only when a query returns several records or expands relations; a write or a single read converts as before. Targeted median
gain 55.5 % (identical sources 8.7 %), 10 of 10 trials improved. `record-update-wide` was flagged (+4.9 %, identical 3.7 %) and measured again with
10 trials: not repeated.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| record-find-100 (target) | p50 | 5 | -53.4 % | -54.4 % to -53.1 % | 6.5 % | 100.0 % |
| record-find-100-wide (target) | p50 | 5 | -57.6 % | -58.0 % to -57.5 % | 10.8 % | 100.0 % |

- Rule, p50: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 55.5 %, identical sources 8.7 %, 100.0 % of 10 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (28 compared): `record-update-wide` +4.9 % (identical 3.7 %, not repeated by the rerun).
- Decision: adopted (p50).

### records-cache-3: cache keyed by the native collection

Keyed by collection id, the cache could show a hidden field: when the collection is saved between the find and the expand of one read, the expanded
records have another schema under the same id. Now the key is the native collection object, which all records of one find share and a schema change
replaces. `npm run candidate -w tests/perf -- records-cache-3 --targets record-find-100,record-find-100-wide`: targeted median gain 54.7 %
(identical sources 8.7 %), 10 of 10 trials improved. At the large scale the median gains are 53.9 and 57.4 %. The metadata calls stay at 16 and 67.
The run was noisy: small trial 0 was repeated once and small trial 4 twice, and the trial ranges are wide (-28.9 to -61.8 % on the wide schema).
So it confirms the gain, not a difference of a few percent between the two keys. `record-find-1` (+8.5 %) stays inside its identical-source
difference of 27.3 %.

| fixture | metric | trials | median change | range | identical sources | improved trials |
|---|---|---:|---:|---:|---:|---:|
| record-find-100 (target) | p50 | 5 | -51.9 % | -58.5 % to -37.8 % | 6.5 % | 100.0 % |
| record-find-100-wide (target) | p50 | 5 | -57.5 % | -61.8 % to -28.9 % | 10.8 % | 100.0 % |

- Rule, p50: adopted. the gain holds and no other fixture is repeatedly slower; targeted median gain 54.7 %, identical sources 8.7 %, 100.0 % of 10 targeted trials improved.
- Targets slower at p50 than identical sources differ: none.
- Other fixtures slower at p50 than identical sources differ (3 compared): none.
- Decision: adopted (p50).

### Not adopted, no run

- A field list kept across queries or writes would also help single records. It could outlive a schema change in the same JSVM runtime, and a wrong
  `hidden` flag would expose a field.
- Saving through SQL instead of `app.save` skips validation and hooks.

<!-- records-report:begin (generated by npm run report -w tests/perf; do not edit) -->

Generated from `results/records-final.json` (created 2026-12-11T07:31:32.233Z, protocol 2, 5 paired trials of 200 samples and
200 individual executions) and, for the difference of identical sources, `results/records-baseline.json`. `baseline` is the source of commit
d41cca8, `worktree` the source with `returning` and the cache keyed by collection id. Times are ms per operation; p50 is a percentile of batch means, individual p95 one of single executions.
Overhead and ratio compare `worktree` with hand-written code that returns the same thing: nothing, the native Record, or the same plain object.
Trials repeated because vanilla-plain itself was slowed by the machine: none.

#### Record writes, small scale

| write, returned | hand-written p50 | baseline p50 | worktree p50 | overhead | ratio | individual p95, hand-written / baseline / worktree | p95 overhead |
|---|---:|---:|---:|---:|---:|---:|---:|
| record-create, plain | 0.048 | 0.068 | 0.070 | 0.022 | 1.46x | 0.057 / 0.089 / 0.097 | 0.040 |
| record-create, native | 0.044 | - | 0.050 | 0.006 | 1.14x | 0.049 / - / 0.047 | -0.002 |
| record-create, none | 0.044 | - | 0.049 | 0.006 | 1.13x | 0.046 / - / 0.066 | 0.020 |
| record-create-wide, plain | 0.130 | 0.189 | 0.197 | 0.067 | 1.51x | 0.152 / 0.297 / 0.292 | 0.140 |
| record-create-wide, native | 0.114 | - | 0.122 | 0.008 | 1.07x | 0.162 / - / 0.153 | -0.009 |
| record-create-wide, none | 0.105 | - | 0.126 | 0.021 | 1.20x | 0.145 / - / 0.158 | 0.013 |
| record-update, plain | 0.056 | 0.074 | 0.076 | 0.019 | 1.34x | 0.066 / 0.086 / 0.105 | 0.039 |
| record-update, native | 0.052 | - | 0.057 | 0.005 | 1.09x | 0.062 / - / 0.067 | 0.005 |
| record-update, none | 0.052 | - | 0.056 | 0.004 | 1.08x | 0.058 / - / 0.061 | 0.003 |
| record-update-wide, plain | 0.135 | 0.198 | 0.203 | 0.068 | 1.50x | 0.152 / 0.246 / 0.266 | 0.114 |
| record-update-wide, native | 0.116 | - | 0.125 | 0.009 | 1.08x | 0.125 / - / 0.136 | 0.011 |
| record-update-wide, none | 0.120 | - | 0.120 | 0.001 | 1.01x | 0.136 / - / 0.140 | 0.004 |
| record-save, plain | 0.034 | 0.053 | 0.053 | 0.019 | 1.56x | 0.038 / 0.057 / 0.069 | 0.031 |
| record-save, native | 0.030 | - | 0.035 | 0.005 | 1.17x | 0.039 / - / 0.038 | -0.001 |
| record-save, none | 0.031 | - | 0.034 | 0.003 | 1.09x | 0.038 / - / 0.041 | 0.003 |
| record-save-wide, plain | 0.106 | 0.161 | 0.168 | 0.062 | 1.58x | 0.143 / 0.207 / 0.264 | 0.121 |
| record-save-wide, native | 0.085 | - | 0.094 | 0.009 | 1.11x | 0.101 / - / 0.098 | -0.003 |
| record-save-wide, none | 0.086 | - | 0.094 | 0.008 | 1.09x | 0.104 / - / 0.101 | -0.003 |
| record-tx, plain | 0.058 | 0.076 | 0.075 | 0.017 | 1.30x | 0.068 / 0.126 / 0.104 | 0.036 |
| record-tx, native | 0.053 | - | 0.057 | 0.005 | 1.09x | 0.062 / - / 0.066 | 0.004 |
| record-tx, none | 0.053 | - | 0.058 | 0.005 | 1.09x | 0.061 / - / 0.066 | 0.005 |
| record-tx-wide, plain | 0.148 | 0.200 | 0.210 | 0.062 | 1.42x | 0.186 / 0.334 / 0.309 | 0.123 |
| record-tx-wide, native | 0.128 | - | 0.136 | 0.008 | 1.06x | 0.140 / - / 0.167 | 0.027 |
| record-tx-wide, none | 0.129 | - | 0.133 | 0.004 | 1.03x | 0.159 / - / 0.176 | 0.017 |

#### What `native` and `none` save, small scale

| write | mode | change against baseline plain (trial range) | relative | trials faster |
|---|---|---:|---:|---:|
| record-create | native | -0.017 ms (-0.019 to -0.016) | -24.9 % | 5 of 5 |
| record-create | none | -0.018 ms (-0.023 to -0.015) | -28.2 % | 5 of 5 |
| record-create-wide | native | -0.074 ms (-0.100 to -0.062) | -40.2 % | 5 of 5 |
| record-create-wide | none | -0.075 ms (-0.100 to -0.058) | -38.7 % | 5 of 5 |
| record-update | native | -0.017 ms (-0.020 to -0.015) | -22.9 % | 5 of 5 |
| record-update | none | -0.018 ms (-0.027 to -0.016) | -24.9 % | 5 of 5 |
| record-update-wide | native | -0.071 ms (-0.079 to -0.061) | -35.6 % | 5 of 5 |
| record-update-wide | none | -0.076 ms (-0.080 to -0.066) | -38.1 % | 5 of 5 |
| record-save | native | -0.018 ms (-0.020 to -0.017) | -34.2 % | 5 of 5 |
| record-save | none | -0.018 ms (-0.021 to -0.010) | -33.5 % | 5 of 5 |
| record-save-wide | native | -0.068 ms (-0.125 to -0.059) | -41.9 % | 5 of 5 |
| record-save-wide | none | -0.068 ms (-0.105 to -0.059) | -42.1 % | 5 of 5 |
| record-tx | native | -0.018 ms (-0.022 to -0.016) | -23.5 % | 5 of 5 |
| record-tx | none | -0.018 ms (-0.026 to -0.015) | -23.9 % | 5 of 5 |
| record-tx-wide | native | -0.064 ms (-0.067 to -0.050) | -31.0 % | 5 of 5 |
| record-tx-wide | none | -0.067 ms (-0.073 to -0.052) | -33.4 % | 5 of 5 |

#### Reads, small scale

| read | hand-written p50 | baseline p50 | worktree p50 | overhead | ratio | individual p95, hand-written / baseline / worktree | p95 overhead |
|---|---:|---:|---:|---:|---:|---:|---:|
| record-find-1 | 0.025 | 0.076 | 0.076 | 0.051 | 2.98x | 0.071 / 0.113 / 0.134 | 0.063 |
| record-find-1-wide | 0.051 | 0.144 | 0.145 | 0.093 | 2.82x | 0.066 / 0.273 / 0.245 | 0.179 |
| record-find-100 | 0.644 | 1.965 | 0.882 | 0.238 | 1.37x | 1.220 / 2.902 / 1.695 | 0.475 |
| record-find-100-wide | 2.295 | 7.613 | 3.164 | 0.869 | 1.38x | 3.025 / 8.085 / 4.062 | 1.037 |
| record-find-100-select | 0.783 | 0.978 | 0.986 | 0.202 | 1.26x | 1.476 / 1.896 / 1.842 | 0.366 |
| record-sql-1 | 0.021 | 0.059 | 0.060 | 0.039 | 2.91x | 0.028 / 0.064 / 0.060 | 0.032 |
| record-sql-read | 0.108 | 0.186 | 0.197 | 0.089 | 1.83x | 0.141 / 0.318 / 0.365 | 0.224 |
| pk | 0.021 | 0.062 | 0.069 | 0.048 | 3.21x | 0.029 / 0.106 / 0.075 | 0.046 |
| rows-100-wide | 0.818 | 0.791 | 0.810 | -0.009 | 0.99x | 1.494 / 1.547 / 1.442 | -0.052 |

#### Stages of `createRecords` reads, small scale (ms, p50)

| read | variant | createRecords | builder | compile | native execution | result conversion | full |
|---|---|---:|---:|---:|---:|---:|---:|
| record-find-1 | baseline | 0.003 | 0.021 | 0.007 | 0.019 | 0.020 | 0.076 |
| record-find-1 | worktree | 0.003 | 0.020 | 0.007 | 0.019 | 0.021 | 0.076 |
| record-find-100-wide | baseline | 0.003 | 0.030 | 0.008 | 0.514 | 7.002 | 7.613 |
| record-find-100-wide | worktree | 0.003 | 0.030 | 0.007 | 0.514 | 2.580 | 3.164 |

#### Regression check, small scale

Median paired p50 change of 30 fixtures that exist in both sources, beyond the difference of identical sources (in brackets).
Slower, a regression: none.
Faster: record-find-100 -55.1 % (6.5 %), record-find-100-wide -57.9 % (10.8 %), record-find-100-wide~prebuilt -59.7 % (13.2 %).

#### Record writes, large scale

| write, returned | hand-written p50 | baseline p50 | worktree p50 | overhead | ratio | individual p95, hand-written / baseline / worktree | p95 overhead |
|---|---:|---:|---:|---:|---:|---:|---:|
| record-create, plain | 0.037 | 0.055 | 0.055 | 0.018 | 1.49x | 0.041 / 0.082 / 0.084 | 0.043 |
| record-create, native | 0.033 | - | 0.038 | 0.005 | 1.14x | 0.038 / - / 0.042 | 0.004 |
| record-create, none | 0.033 | - | 0.038 | 0.005 | 1.14x | 0.035 / - / 0.046 | 0.011 |
| record-create-wide, plain | 0.115 | 0.186 | 0.187 | 0.071 | 1.62x | 0.129 / 0.266 / 0.307 | 0.178 |
| record-create-wide, native | 0.104 | - | 0.117 | 0.013 | 1.12x | 0.107 / - / 0.132 | 0.025 |
| record-create-wide, none | 0.103 | - | 0.116 | 0.013 | 1.13x | 0.108 / - / 0.120 | 0.012 |
| record-update, plain | 0.057 | 0.073 | 0.076 | 0.019 | 1.33x | 0.065 / 0.079 / 0.086 | 0.021 |
| record-update, native | 0.052 | - | 0.057 | 0.005 | 1.09x | 0.058 / - / 0.065 | 0.007 |
| record-update, none | 0.053 | - | 0.058 | 0.005 | 1.09x | 0.059 / - / 0.067 | 0.008 |
| record-update-wide, plain | 0.140 | 0.188 | 0.188 | 0.047 | 1.34x | 0.171 / 0.242 / 0.224 | 0.053 |
| record-update-wide, native | 0.118 | - | 0.122 | 0.004 | 1.04x | 0.129 / - / 0.138 | 0.009 |
| record-update-wide, none | 0.118 | - | 0.122 | 0.003 | 1.03x | 0.143 / - / 0.136 | -0.007 |
| record-save, plain | 0.034 | 0.052 | 0.052 | 0.019 | 1.55x | 0.037 / 0.061 / 0.059 | 0.022 |
| record-save, native | 0.030 | - | 0.035 | 0.005 | 1.17x | 0.034 / - / 0.039 | 0.005 |
| record-save, none | 0.030 | - | 0.035 | 0.005 | 1.17x | 0.033 / - / 0.042 | 0.009 |
| record-save-wide, plain | 0.102 | 0.165 | 0.158 | 0.057 | 1.56x | 0.115 / 0.170 / 0.203 | 0.088 |
| record-save-wide, native | 0.082 | - | 0.088 | 0.006 | 1.07x | 0.094 / - / 0.102 | 0.008 |
| record-save-wide, none | 0.082 | - | 0.088 | 0.006 | 1.07x | 0.093 / - / 0.105 | 0.012 |
| record-tx, plain | 0.060 | 0.078 | 0.078 | 0.018 | 1.30x | 0.067 / 0.086 / 0.091 | 0.024 |
| record-tx, native | 0.054 | - | 0.058 | 0.004 | 1.08x | 0.059 / - / 0.067 | 0.008 |
| record-tx, none | 0.054 | - | 0.059 | 0.005 | 1.09x | 0.060 / - / 0.074 | 0.014 |
| record-tx-wide, plain | 0.149 | 0.214 | 0.199 | 0.051 | 1.34x | 0.190 / 0.288 / 0.358 | 0.168 |
| record-tx-wide, native | 0.127 | - | 0.133 | 0.006 | 1.04x | 0.142 / - / 0.145 | 0.003 |
| record-tx-wide, none | 0.128 | - | 0.133 | 0.005 | 1.04x | 0.141 / - / 0.150 | 0.009 |

#### What `native` and `none` save, large scale

| write | mode | change against baseline plain (trial range) | relative | trials faster |
|---|---|---:|---:|---:|
| record-create | native | -0.017 ms (-0.020 to -0.017) | -31.6 % | 5 of 5 |
| record-create | none | -0.017 ms (-0.018 to -0.016) | -30.8 % | 5 of 5 |
| record-create-wide | native | -0.070 ms (-0.107 to -0.052) | -37.5 % | 5 of 5 |
| record-create-wide | none | -0.069 ms (-0.105 to -0.058) | -37.3 % | 5 of 5 |
| record-update | native | -0.015 ms (-0.019 to -0.008) | -21.1 % | 5 of 5 |
| record-update | none | -0.015 ms (-0.019 to -0.004) | -20.5 % | 5 of 5 |
| record-update-wide | native | -0.068 ms (-0.075 to -0.055) | -34.3 % | 5 of 5 |
| record-update-wide | none | -0.067 ms (-0.076 to -0.062) | -35.5 % | 5 of 5 |
| record-save | native | -0.017 ms (-0.017 to -0.013) | -32.8 % | 5 of 5 |
| record-save | none | -0.017 ms (-0.018 to -0.013) | -32.8 % | 5 of 5 |
| record-save-wide | native | -0.073 ms (-0.084 to -0.062) | -43.2 % | 5 of 5 |
| record-save-wide | none | -0.077 ms (-0.095 to -0.054) | -46.6 % | 5 of 5 |
| record-tx | native | -0.020 ms (-0.021 to -0.016) | -24.8 % | 5 of 5 |
| record-tx | none | -0.018 ms (-0.020 to -0.018) | -23.7 % | 5 of 5 |
| record-tx-wide | native | -0.081 ms (-0.096 to -0.061) | -37.8 % | 5 of 5 |
| record-tx-wide | none | -0.081 ms (-0.087 to -0.063) | -38.0 % | 5 of 5 |

#### Reads, large scale

| read | hand-written p50 | baseline p50 | worktree p50 | overhead | ratio | individual p95, hand-written / baseline / worktree | p95 overhead |
|---|---:|---:|---:|---:|---:|---:|---:|
| record-find-1 | 0.026 | 0.075 | 0.075 | 0.049 | 2.88x | 0.039 / 0.113 / 0.104 | 0.065 |
| record-find-1-wide | 0.051 | 0.137 | 0.140 | 0.089 | 2.75x | 0.059 / 0.230 / 0.243 | 0.184 |
| record-find-100 | 0.599 | 1.824 | 0.849 | 0.250 | 1.42x | 1.036 / 2.430 / 1.544 | 0.508 |
| record-find-100-wide | 2.125 | 6.958 | 2.947 | 0.822 | 1.39x | 2.716 / 7.257 / 3.486 | 0.770 |
| record-find-100-select | 0.728 | 0.910 | 0.906 | 0.178 | 1.24x | 1.314 / 1.577 / 1.584 | 0.270 |
| record-sql-1 | 0.021 | 0.059 | 0.059 | 0.038 | 2.80x | 0.027 / 0.105 / 0.096 | 0.069 |
| record-sql-read | 0.111 | 0.194 | 0.193 | 0.082 | 1.74x | 0.127 / 0.305 / 0.240 | 0.113 |
| pk | 0.020 | 0.065 | 0.065 | 0.044 | 3.19x | 0.025 / 0.070 / 0.065 | 0.040 |
| rows-100-wide | 0.750 | 0.745 | 0.738 | -0.013 | 0.98x | 1.195 / 1.285 / 1.391 | 0.196 |

#### Stages of `createRecords` reads, large scale (ms, p50)

| read | variant | createRecords | builder | compile | native execution | result conversion | full |
|---|---|---:|---:|---:|---:|---:|---:|
| record-find-1 | baseline | 0.003 | 0.018 | 0.006 | 0.020 | 0.021 | 0.075 |
| record-find-1 | worktree | 0.003 | 0.018 | 0.006 | 0.020 | 0.021 | 0.075 |
| record-find-100-wide | baseline | 0.003 | 0.027 | 0.006 | 0.484 | 6.383 | 6.958 |
| record-find-100-wide | worktree | 0.003 | 0.027 | 0.006 | 0.484 | 2.394 | 2.947 |

#### Regression check, large scale

Median paired p50 change of 30 fixtures that exist in both sources, beyond the difference of identical sources (in brackets).
Slower, a regression: none.
Faster: record-find-100 -53.6 % (6.6 %), record-find-100-wide -57.5 % (7.9 %), record-find-100-wide~prebuilt -58.0 % (8.2 %).

#### Calls per operation

Counted in the untimed check on a `--dev` server, as hand-written / baseline / worktree.

| fixture | SQL statements | app and query calls | `Record.set` | other Record calls | field metadata calls |
|---|---:|---:|---:|---:|---:|
| record-create | 1 / 1 / 1 | 2 / 2 / 2 | 3 / 3 / 3 | 6 / 6 / 6 | 0 / 16 / 16 |
| record-create-native | 1 / - / 1 | 2 / - / 2 | 3 / - / 3 | 0 / - / 0 | 0 / - / 0 |
| record-create-none | 1 / - / 1 | 2 / - / 2 | 3 / - / 3 | 0 / - / 0 | 0 / - / 0 |
| record-create-wide | 2 / 2 / 2 | 2 / 2 / 2 | 19 / 19 / 19 | 22 / 22 / 22 | 0 / 67 / 67 |
| record-create-wide-native | 2 / - / 2 | 2 / - / 2 | 19 / - / 19 | 0 / - / 0 | 0 / - / 0 |
| record-create-wide-none | 2 / - / 2 | 2 / - / 2 | 19 / - / 19 | 0 / - / 0 | 0 / - / 0 |
| record-update | 2 / 2 / 2 | 2 / 2 / 2 | 1 / 1 / 1 | 6 / 6 / 6 | 0 / 16 / 16 |
| record-update-native | 2 / - / 2 | 2 / - / 2 | 1 / - / 1 | 0 / - / 0 | 0 / - / 0 |
| record-update-none | 2 / - / 2 | 2 / - / 2 | 1 / - / 1 | 0 / - / 0 | 0 / - / 0 |
| record-update-wide | 3 / 3 / 3 | 2 / 2 / 2 | 3 / 3 / 3 | 22 / 22 / 22 | 0 / 67 / 67 |
| record-update-wide-native | 3 / - / 3 | 2 / - / 2 | 3 / - / 3 | 0 / - / 0 | 0 / - / 0 |
| record-update-wide-none | 3 / - / 3 | 2 / - / 2 | 3 / - / 3 | 0 / - / 0 | 0 / - / 0 |
| record-save | 1 / 1 / 1 | 1 / 1 / 1 | 1 / 1 / 1 | 6 / 7 / 7 | 0 / 16 / 16 |
| record-save-native | 1 / - / 1 | 1 / - / 1 | 1 / - / 1 | 0 / - / 1 | 0 / - / 0 |
| record-save-none | 1 / - / 1 | 1 / - / 1 | 1 / - / 1 | 0 / - / 1 | 0 / - / 0 |
| record-save-wide | 2 / 2 / 2 | 1 / 1 / 1 | 3 / 3 / 3 | 22 / 23 / 23 | 0 / 67 / 67 |
| record-save-wide-native | 2 / - / 2 | 1 / - / 1 | 3 / - / 3 | 0 / - / 1 | 0 / - / 0 |
| record-save-wide-none | 2 / - / 2 | 1 / - / 1 | 3 / - / 3 | 0 / - / 1 | 0 / - / 0 |
| record-tx | 2 / 2 / 2 | 3 / 3 / 3 | 1 / 1 / 1 | 6 / 6 / 6 | 0 / 16 / 16 |
| record-tx-native | 2 / - / 2 | 3 / - / 3 | 1 / - / 1 | 0 / - / 0 | 0 / - / 0 |
| record-tx-none | 2 / - / 2 | 3 / - / 3 | 1 / - / 1 | 0 / - / 0 | 0 / - / 0 |
| record-tx-wide | 3 / 3 / 3 | 3 / 3 / 3 | 3 / 3 / 3 | 22 / 22 / 22 | 0 / 67 / 67 |
| record-tx-wide-native | 3 / - / 3 | 3 / - / 3 | 3 / - / 3 | 0 / - / 0 | 0 / - / 0 |
| record-tx-wide-none | 3 / - / 3 | 3 / - / 3 | 3 / - / 3 | 0 / - / 0 | 0 / - / 0 |
| record-find-1 | 1 / 1 / 1 | 1 / 1 / 1 | 0 / 0 / 0 | 6 / 6 / 6 | 0 / 16 / 16 |
| record-find-1-wide | 1 / 1 / 1 | 1 / 1 / 1 | 0 / 0 / 0 | 22 / 22 / 22 | 0 / 67 / 67 |
| record-find-100 | 1 / 1 / 1 | 1 / 1 / 1 | 0 / 0 / 0 | 600 / 600 / 600 | 0 / 1600 / 16 |
| record-find-100-wide | 1 / 1 / 1 | 1 / 1 / 1 | 0 / 0 / 0 | 2200 / 2200 / 2200 | 0 / 6700 / 67 |
| record-find-100-select | 1 / 1 / 1 | 1 / 1 / 1 | 0 / 0 / 0 | 300 / 300 / 300 | 0 / 0 / 0 |
| record-sql-1 | 1 / 1 / 1 | 2 / 2 / 2 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| record-sql-read | 1 / 1 / 1 | 2 / 2 / 2 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |

<!-- records-report:end -->

## feature_006 comparisons (per-request Context, package change, consumer porting, FTS path, createRecordSql signature)

The run names, variants and fixtures of each comparison are listed in README.md ("feature_006 comparisons") and in `COMPARISONS`
of `src/fixtures.ts`. The consumer-porting fixtures are synthetic. Results from older runs (`records-final`, `records-cache-3`,
`review-r2-fts`) are not measurements of these comparisons, and the `review-r2-fts` thresholds apply only to that comparison.

<!-- feature-006-report:begin (generated by npm run report -w tests/perf; do not edit) -->

Generated from `results/f006-context.json` (created 2026-12-19T04:26:26.102Z, protocol 2): 5 paired trials, 200 batches
of about 10 ms and 200 individual executions per trial, clock reading 6 us. Times are ms per operation in the JSVM;
batch p50/p95 are medians over trials of the batch-mean percentiles, individual p95 the median of each trial's single-execution p95. Call counts
come from the separate deterministic check pass, not from the timed runs.

#### Per-request Context cost: adapters created per call against one Context per request (txApp in both transaction paths)

Variants: worktree, vanilla-native, vanilla-plain. Fixtures: adapter-dbx, adapter-records, context-single-adapter, context-single-context, context-repos-per-call, context-repos-reused, context-tx-per-call, context-tx-reused.

small scale:

| fixture | variant | trials | batch p50 | batch p95 | individual p95 | against | difference p50 | ratio p50 | ratio p95 | statements | calls |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| adapter-dbx | worktree | 5 | 0.022 | 0.035 | 0.046 | - | - | - | - | - | boundaryCalls 0, recordSets 0, DynamicModel 0, nullString 0, nullInt 0, recordReads 0, fieldReads 0, arrayOf 0, nullFloat 0, nullBool 0, Record 0 |
| adapter-records | worktree | 5 | 0.007 | 0.010 | 0.025 | - | - | - | - | - | boundaryCalls 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, Record 0, recordSets 0, recordReads 0, nullInt 0, nullFloat 0, nullBool 0 |
| context-single-adapter | worktree | 5 | 0.303 | 0.462 | 0.527 | - | - | - | - | 1 | arrayOf 0, Record 0, fieldReads 16, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 1, recordSets 0, recordReads 6 |
| context-single-adapter | vanilla-native | 5 | 0.090 | 0.116 | 0.146 | - | - | - | - | 1 | recordReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 1, recordSets 0, fieldReads 0, Record 0 |
| context-single-adapter | vanilla-plain | 5 | 0.117 | 0.155 | 0.175 | - | - | - | - | 1 | fieldReads 0, arrayOf 0, boundaryCalls 1, recordReads 6, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, recordSets 0 |
| context-single-context | worktree | 5 | 0.320 | 0.449 | 0.524 | context-single-adapter worktree | 0.017 | 1.06x | 0.97x | 1 | recordReads 6, fieldReads 16, DynamicModel 0, arrayOf 0, nullString 0, Record 0, recordSets 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 1 |
| context-single-context | vanilla-native | 5 | 0.090 | 0.111 | 0.140 | context-single-adapter vanilla-native | 0.001 | 1.01x | 0.96x | 1 | boundaryCalls 1, recordSets 0, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, recordReads 0, fieldReads 0, nullString 0, nullBool 0, Record 0 |
| context-single-context | vanilla-plain | 5 | 0.118 | 0.146 | 0.195 | context-single-adapter vanilla-plain | 0.001 | 1.01x | 0.94x | 1 | recordReads 6, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, Record 0, boundaryCalls 1, recordSets 0, arrayOf 0, nullBool 0 |
| context-repos-per-call | worktree | 5 | 0.656 | 0.947 | 1.266 | - | - | - | - | 2 | nullBool 0, boundaryCalls 5, recordReads 6, fieldReads 16, Record 0, recordSets 0, DynamicModel 1, arrayOf 1, nullString 0, nullInt 0, nullFloat 0 |
| context-repos-per-call | vanilla-native | 5 | 0.215 | 0.283 | 0.282 | - | - | - | - | 2 | boundaryCalls 8, recordReads 0, DynamicModel 1, nullString 0, nullInt 0, nullBool 0, Record 0, recordSets 0, fieldReads 0, arrayOf 1, nullFloat 0 |
| context-repos-per-call | vanilla-plain | 5 | 0.246 | 0.329 | 0.312 | - | - | - | - | 2 | recordReads 6, fieldReads 0, DynamicModel 1, nullBool 0, boundaryCalls 8, arrayOf 1, nullString 0, nullInt 0, nullFloat 0, Record 0, recordSets 0 |
| context-repos-reused | worktree | 5 | 0.651 | 0.915 | 1.377 | context-repos-per-call worktree | -0.005 | 0.99x | 0.97x | 2 | DynamicModel 1, nullInt 0, nullFloat 0, nullBool 0, Record 0, recordSets 0, fieldReads 16, arrayOf 1, nullString 0, boundaryCalls 5, recordReads 6 |
| context-repos-reused | vanilla-native | 5 | 0.213 | 0.258 | 0.293 | context-repos-per-call vanilla-native | -0.002 | 0.99x | 0.91x | 2 | boundaryCalls 8, recordReads 0, DynamicModel 1, arrayOf 1, nullFloat 0, recordSets 0, fieldReads 0, nullString 0, nullInt 0, nullBool 0, Record 0 |
| context-repos-reused | vanilla-plain | 5 | 0.246 | 0.305 | 0.330 | context-repos-per-call vanilla-plain | 0.000 | 1.00x | 0.93x | 2 | nullInt 0, nullFloat 0, boundaryCalls 8, recordReads 6, nullBool 0, Record 0, recordSets 0, fieldReads 0, DynamicModel 1, arrayOf 1, nullString 0 |
| context-tx-per-call | worktree | 5 | 1.078 | 1.431 | 2.181 | - | - | - | - | 4 | arrayOf 1, nullString 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 8, recordSets 1, DynamicModel 1, nullInt 0, recordReads 12, fieldReads 32 |
| context-tx-per-call | vanilla-native | 5 | 0.462 | 0.640 | 0.692 | - | - | - | - | 4 | nullInt 0, nullFloat 0, recordReads 0, nullBool 0, Record 0, boundaryCalls 11, recordSets 1, fieldReads 0, DynamicModel 1, arrayOf 1, nullString 0 |
| context-tx-per-call | vanilla-plain | 5 | 0.539 | 0.756 | 0.702 | - | - | - | - | 4 | fieldReads 0, arrayOf 1, nullString 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 11, DynamicModel 1, Record 0, recordSets 1, recordReads 12 |
| context-tx-reused | worktree | 5 | 1.052 | 1.647 | 1.893 | context-tx-per-call worktree | -0.026 | 0.98x | 1.15x | 4 | DynamicModel 1, nullString 0, nullBool 0, Record 0, boundaryCalls 8, recordSets 1, recordReads 12, fieldReads 32, arrayOf 1, nullInt 0, nullFloat 0 |
| context-tx-reused | vanilla-native | 5 | 0.465 | 0.671 | 0.587 | context-tx-per-call vanilla-native | 0.003 | 1.01x | 1.05x | 4 | DynamicModel 1, nullString 0, nullInt 0, recordSets 1, arrayOf 1, nullFloat 0, nullBool 0, Record 0, boundaryCalls 11, recordReads 0, fieldReads 0 |
| context-tx-reused | vanilla-plain | 5 | 0.541 | 0.766 | 0.743 | context-tx-per-call vanilla-plain | 0.002 | 1.00x | 1.01x | 4 | recordSets 1, recordReads 12, fieldReads 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 11, DynamicModel 1, arrayOf 1 |

large scale:

| fixture | variant | trials | batch p50 | batch p95 | individual p95 | against | difference p50 | ratio p50 | ratio p95 | statements | calls |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| adapter-dbx | worktree | 5 | 0.021 | 0.032 | 0.030 | - | - | - | - | - | recordReads 0, DynamicModel 0, arrayOf 0, nullInt 0, nullBool 0, Record 0, fieldReads 0, nullString 0, nullFloat 0, boundaryCalls 0, recordSets 0 |
| adapter-records | worktree | 5 | 0.007 | 0.009 | 0.028 | - | - | - | - | - | boundaryCalls 0, recordReads 0, fieldReads 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, recordSets 0, DynamicModel 0, nullBool 0, Record 0 |
| context-single-adapter | worktree | 5 | 0.295 | 0.391 | 0.452 | - | - | - | - | 1 | recordSets 0, DynamicModel 0, nullString 0, boundaryCalls 1, recordReads 6, fieldReads 16, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, Record 0 |
| context-single-adapter | vanilla-native | 5 | 0.093 | 0.119 | 0.142 | - | - | - | - | 1 | boundaryCalls 1, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, Record 0, recordSets 0, recordReads 0, arrayOf 0, nullBool 0 |
| context-single-adapter | vanilla-plain | 5 | 0.121 | 0.151 | 0.182 | - | - | - | - | 1 | arrayOf 0, nullFloat 0, recordReads 6, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullBool 0, Record 0, boundaryCalls 1, recordSets 0 |
| context-single-context | worktree | 5 | 0.327 | 0.449 | 0.559 | context-single-adapter worktree | 0.032 | 1.11x | 1.15x | 1 | recordReads 6, fieldReads 16, arrayOf 0, nullString 0, nullBool 0, boundaryCalls 1, recordSets 0, DynamicModel 0, nullInt 0, nullFloat 0, Record 0 |
| context-single-context | vanilla-native | 5 | 0.096 | 0.127 | 0.138 | context-single-adapter vanilla-native | 0.003 | 1.04x | 1.07x | 1 | nullBool 0, boundaryCalls 1, recordSets 0, recordReads 0, fieldReads 0, nullString 0, nullInt 0, Record 0, DynamicModel 0, arrayOf 0, nullFloat 0 |
| context-single-context | vanilla-plain | 5 | 0.126 | 0.171 | 0.198 | context-single-adapter vanilla-plain | 0.005 | 1.04x | 1.13x | 1 | fieldReads 0, nullFloat 0, nullBool 0, Record 0, recordReads 6, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, boundaryCalls 1, recordSets 0 |
| context-repos-per-call | worktree | 5 | 0.687 | 1.135 | 1.293 | - | - | - | - | 2 | fieldReads 16, arrayOf 1, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 5, recordReads 6, DynamicModel 1, nullString 0, recordSets 0 |
| context-repos-per-call | vanilla-native | 5 | 0.220 | 0.274 | 0.347 | - | - | - | - | 2 | recordSets 0, recordReads 0, DynamicModel 1, arrayOf 1, nullString 0, nullBool 0, Record 0, boundaryCalls 8, fieldReads 0, nullInt 0, nullFloat 0 |
| context-repos-per-call | vanilla-plain | 5 | 0.252 | 0.325 | 0.344 | - | - | - | - | 2 | nullFloat 0, nullBool 0, Record 0, boundaryCalls 8, recordReads 6, arrayOf 1, recordSets 0, fieldReads 0, DynamicModel 1, nullString 0, nullInt 0 |
| context-repos-reused | worktree | 5 | 0.666 | 0.934 | 1.242 | context-repos-per-call worktree | -0.021 | 0.97x | 0.82x | 2 | nullInt 0, nullFloat 0, recordReads 6, fieldReads 16, arrayOf 1, nullString 0, nullBool 0, Record 0, boundaryCalls 5, recordSets 0, DynamicModel 1 |
| context-repos-reused | vanilla-native | 5 | 0.221 | 0.259 | 0.298 | context-repos-per-call vanilla-native | 0.001 | 1.00x | 0.95x | 2 | nullBool 0, boundaryCalls 8, nullInt 0, nullFloat 0, Record 0, recordSets 0, recordReads 0, fieldReads 0, DynamicModel 1, arrayOf 1, nullString 0 |
| context-repos-reused | vanilla-plain | 5 | 0.252 | 0.313 | 0.329 | context-repos-per-call vanilla-plain | 0.000 | 1.00x | 0.96x | 2 | nullString 0, nullInt 0, boundaryCalls 8, DynamicModel 1, arrayOf 1, nullFloat 0, nullBool 0, Record 0, recordSets 0, recordReads 6, fieldReads 0 |
| context-tx-per-call | worktree | 5 | 1.114 | 1.661 | 2.045 | - | - | - | - | 4 | nullInt 0, nullBool 0, Record 0, boundaryCalls 8, recordSets 1, fieldReads 32, arrayOf 1, nullString 0, nullFloat 0, recordReads 12, DynamicModel 1 |
| context-tx-per-call | vanilla-native | 5 | 0.484 | 0.673 | 0.704 | - | - | - | - | 4 | fieldReads 0, DynamicModel 1, arrayOf 1, nullString 0, nullInt 0, nullFloat 0, Record 0, boundaryCalls 11, recordReads 0, nullBool 0, recordSets 1 |
| context-tx-per-call | vanilla-plain | 5 | 0.546 | 0.818 | 0.642 | - | - | - | - | 4 | boundaryCalls 11, fieldReads 0, arrayOf 1, nullString 0, nullInt 0, Record 0, recordSets 1, recordReads 12, DynamicModel 1, nullFloat 0, nullBool 0 |
| context-tx-reused | worktree | 5 | 1.061 | 1.449 | 1.636 | context-tx-per-call worktree | -0.053 | 0.95x | 0.87x | 4 | boundaryCalls 8, fieldReads 32, DynamicModel 1, nullString 0, nullBool 0, Record 0, recordSets 1, recordReads 12, arrayOf 1, nullInt 0, nullFloat 0 |
| context-tx-reused | vanilla-native | 5 | 0.478 | 0.704 | 0.625 | context-tx-per-call vanilla-native | -0.007 | 0.99x | 1.05x | 4 | recordSets 1, fieldReads 0, DynamicModel 1, arrayOf 1, nullString 0, nullFloat 0, nullBool 0, recordReads 0, nullInt 0, Record 0, boundaryCalls 11 |
| context-tx-reused | vanilla-plain | 5 | 0.545 | 0.793 | 0.763 | context-tx-per-call vanilla-plain | -0.001 | 1.00x | 0.97x | 4 | Record 0, boundaryCalls 11, recordSets 1, nullString 0, nullBool 0, recordReads 12, fieldReads 0, DynamicModel 1, arrayOf 1, nullInt 0, nullFloat 0 |

Unsupported: small adapter-dbx vanilla-native; small adapter-dbx vanilla-plain; small adapter-records vanilla-native; small adapter-records vanilla-plain; large adapter-dbx vanilla-native; large adapter-dbx vanilla-plain; large adapter-records vanilla-native; large adapter-records vanilla-plain.
Non-equivalent: none.
Within trial noise (the p50 change does not exceed the larger trial range of the two cells): small context-single-context worktree against context-single-adapter worktree; small context-single-context vanilla-native against context-single-adapter vanilla-native; small context-single-context vanilla-plain against context-single-adapter vanilla-plain; small context-repos-reused worktree against context-repos-per-call worktree; small context-repos-reused vanilla-native against context-repos-per-call vanilla-native; small context-repos-reused vanilla-plain against context-repos-per-call vanilla-plain; small context-tx-reused worktree against context-tx-per-call worktree; small context-tx-reused vanilla-native against context-tx-per-call vanilla-native; small context-tx-reused vanilla-plain against context-tx-per-call vanilla-plain; large context-single-context vanilla-native against context-single-adapter vanilla-native; large context-single-context vanilla-plain against context-single-adapter vanilla-plain; large context-repos-reused worktree against context-repos-per-call worktree; large context-repos-reused vanilla-native against context-repos-per-call vanilla-native; large context-repos-reused vanilla-plain against context-repos-per-call vanilla-plain; large context-tx-reused worktree against context-tx-per-call worktree; large context-tx-reused vanilla-native against context-tx-per-call vanilla-native; large context-tx-reused vanilla-plain against context-tx-per-call vanilla-plain.

---

Generated from `results/f006-package.json` (created 2026-12-19T05:44:18.383Z, protocol 2): 5 paired trials, 200 batches
of about 10 ms and 200 individual executions per trial, clock reading 4 us. Times are ms per operation in the JSVM;
batch p50/p95 are medians over trials of the batch-mean percentiles, individual p95 the median of each trial's single-execution p95. Call counts
come from the separate deterministic check pass, not from the timed runs.

#### Package change cost: 42683cc against the candidate and the native path, single and 100-row reads and writes per returning mode

Variants: 42683cc, worktree, vanilla-native, vanilla-plain. Fixtures: record-find-1, record-find-1-wide, record-find-100, record-find-100-wide, record-create, record-create-native, record-create-none, record-create-wide, record-create-wide-native, record-create-wide-none, record-update, record-update-native, record-update-none, record-update-wide, record-update-wide-native, record-update-wide-none, record-save, record-save-native, record-save-none, record-save-wide, record-save-wide-native, record-save-wide-none, record-tx, record-tx-native, record-tx-none, record-tx-wide, record-tx-wide-native, record-tx-wide-none.

small scale:

| fixture | variant | trials | batch p50 | batch p95 | individual p95 | against | difference p50 | ratio p50 | ratio p95 | statements | calls |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| record-find-1 | 42683cc | 5 | 0.248 | 0.333 | 0.428 | - | - | - | - | 1 | nullFloat 0, nullBool 0, recordSets 0, recordReads 6, fieldReads 16, nullInt 0, Record 0, boundaryCalls 1, DynamicModel 0, arrayOf 0, nullString 0 |
| record-find-1 | worktree | 5 | 0.247 | 0.331 | 0.507 | record-find-1 42683cc | -0.001 | 0.99x | 0.99x | 1 | fieldReads 16, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, DynamicModel 0, nullString 0, Record 0, boundaryCalls 1, recordSets 0, recordReads 6 |
| record-find-1 | vanilla-native | 5 | 0.058 | 0.091 | 0.131 | record-find-1 42683cc | -0.191 | 0.23x | 0.27x | 1 | boundaryCalls 1, recordSets 0, recordReads 0, fieldReads 0, nullString 0, nullInt 0, nullBool 0, Record 0, DynamicModel 0, arrayOf 0, nullFloat 0 |
| record-find-1 | vanilla-plain | 5 | 0.081 | 0.123 | 0.132 | record-find-1 42683cc | -0.167 | 0.33x | 0.37x | 1 | recordSets 0, fieldReads 0, DynamicModel 0, nullString 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 1, recordReads 6, arrayOf 0, nullInt 0 |
| record-find-1-wide | 42683cc | 5 | 0.442 | 0.579 | 0.791 | - | - | - | - | 1 | nullFloat 0, recordSets 0, recordReads 22, arrayOf 0, nullString 0, nullBool 0, Record 0, boundaryCalls 1, fieldReads 67, DynamicModel 0, nullInt 0 |
| record-find-1-wide | worktree | 5 | 0.435 | 0.597 | 0.678 | record-find-1-wide 42683cc | -0.007 | 0.98x | 1.03x | 1 | fieldReads 67, arrayOf 0, nullBool 0, Record 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, boundaryCalls 1, recordSets 0, recordReads 22 |
| record-find-1-wide | vanilla-native | 5 | 0.092 | 0.141 | 0.180 | record-find-1-wide 42683cc | -0.350 | 0.21x | 0.24x | 1 | recordSets 0, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0, nullBool 0, arrayOf 0, nullInt 0, nullFloat 0, Record 0, boundaryCalls 1 |
| record-find-1-wide | vanilla-plain | 5 | 0.166 | 0.235 | 0.269 | record-find-1-wide 42683cc | -0.276 | 0.37x | 0.41x | 1 | recordReads 22, fieldReads 0, DynamicModel 0, arrayOf 0, recordSets 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 1 |
| record-find-100 | 42683cc | 5 | 2.182 | 2.883 | 3.852 | - | - | - | - | 1 | boundaryCalls 1, recordSets 0, recordReads 600, arrayOf 0, nullBool 0, Record 0, fieldReads 16, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0 |
| record-find-100 | worktree | 5 | 2.254 | 2.948 | 3.460 | record-find-100 42683cc | 0.072 | 1.03x | 1.02x | 1 | nullInt 0, nullBool 0, Record 0, recordReads 600, fieldReads 16, DynamicModel 0, nullFloat 0, boundaryCalls 1, recordSets 0, arrayOf 0, nullString 0 |
| record-find-100 | vanilla-native | 5 | 0.352 | 0.516 | 0.546 | record-find-100 42683cc | -1.830 | 0.16x | 0.18x | 1 | boundaryCalls 1, recordSets 0, recordReads 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0 |
| record-find-100 | vanilla-plain | 5 | 1.533 | 2.010 | 2.727 | record-find-100 42683cc | -0.649 | 0.70x | 0.70x | 1 | nullInt 0, boundaryCalls 1, recordSets 0, recordReads 600, fieldReads 0, DynamicModel 0, nullFloat 0, nullBool 0, Record 0, arrayOf 0, nullString 0 |
| record-find-100-wide | 42683cc | 5 | 7.567 | 9.501 | 10.827 | - | - | - | - | 1 | boundaryCalls 1, fieldReads 67, DynamicModel 0, arrayOf 0, nullString 0, nullBool 0, Record 0, recordSets 0, recordReads 2200, nullInt 0, nullFloat 0 |
| record-find-100-wide | worktree | 5 | 7.246 | 8.910 | 9.701 | record-find-100-wide 42683cc | -0.321 | 0.96x | 0.94x | 1 | DynamicModel 0, nullString 0, nullFloat 0, Record 0, boundaryCalls 1, recordSets 0, fieldReads 67, arrayOf 0, nullInt 0, nullBool 0, recordReads 2200 |
| record-find-100-wide | vanilla-native | 5 | 1.244 | 1.671 | 2.065 | record-find-100-wide 42683cc | -6.324 | 0.16x | 0.18x | 1 | fieldReads 0, DynamicModel 0, arrayOf 0, nullInt 0, recordReads 0, nullString 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 1, recordSets 0 |
| record-find-100-wide | vanilla-plain | 5 | 5.684 | 7.534 | 7.715 | record-find-100-wide 42683cc | -1.883 | 0.75x | 0.79x | 1 | Record 0, recordSets 0, recordReads 2200, fieldReads 0, DynamicModel 0, arrayOf 0, nullFloat 0, nullBool 0, boundaryCalls 1, nullString 0, nullInt 0 |
| record-create | 42683cc | 5 | 0.177 | 0.237 | 0.264 | - | - | - | - | 1 | boundaryCalls 2, arrayOf 0, nullString 0, nullBool 0, Record 1, recordSets 3, recordReads 6, fieldReads 16, DynamicModel 0, nullInt 0, nullFloat 0 |
| record-create | worktree | 5 | 0.176 | 0.224 | 0.339 | record-create 42683cc | -0.001 | 1.00x | 0.94x | 1 | nullFloat 0, nullBool 0, Record 1, boundaryCalls 2, recordSets 3, recordReads 6, fieldReads 16, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0 |
| record-create | vanilla-native | 5 | 0.091 | 0.117 | 0.159 | record-create 42683cc | -0.085 | 0.52x | 0.49x | 1 | arrayOf 0, nullFloat 0, recordReads 0, fieldReads 0, nullString 0, nullInt 0, nullBool 0, Record 1, boundaryCalls 2, recordSets 3, DynamicModel 0 |
| record-create | vanilla-plain | 5 | 0.111 | 0.144 | 0.193 | record-create 42683cc | -0.066 | 0.63x | 0.61x | 1 | DynamicModel 0, nullString 0, nullInt 0, boundaryCalls 2, arrayOf 0, nullFloat 0, nullBool 0, Record 1, recordSets 3, recordReads 6, fieldReads 0 |
| record-create-native | 42683cc | 5 | 0.126 | 0.169 | 0.228 | - | - | - | - | 1 | nullFloat 0, nullBool 0, recordSets 3, recordReads 0, arrayOf 0, Record 1, boundaryCalls 2, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0 |
| record-create-native | worktree | 5 | 0.127 | 0.167 | 0.215 | record-create-native 42683cc | 0.001 | 1.01x | 0.99x | 1 | boundaryCalls 2, recordReads 0, fieldReads 0, Record 1, recordSets 3, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0 |
| record-create-native | vanilla-native | 5 | 0.101 | 0.133 | 0.164 | record-create-native 42683cc | -0.025 | 0.80x | 0.79x | 1 | nullString 0, Record 1, boundaryCalls 2, recordSets 3, recordReads 0, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, fieldReads 0 |
| record-create-native | vanilla-plain | 5 | 0.099 | 0.125 | 0.173 | record-create-native 42683cc | -0.027 | 0.79x | 0.74x | 1 | nullString 0, nullFloat 0, nullBool 0, recordSets 3, fieldReads 0, nullInt 0, Record 1, boundaryCalls 2, recordReads 0, DynamicModel 0, arrayOf 0 |
| record-create-none | 42683cc | 5 | 0.128 | 0.163 | 0.227 | - | - | - | - | 1 | boundaryCalls 2, recordSets 3, recordReads 0, fieldReads 0, nullInt 0, nullBool 0, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, Record 1 |
| record-create-none | worktree | 5 | 0.125 | 0.160 | 0.211 | record-create-none 42683cc | -0.003 | 0.98x | 0.99x | 1 | nullInt 0, nullFloat 0, Record 1, recordReads 0, fieldReads 0, nullBool 0, boundaryCalls 2, recordSets 3, DynamicModel 0, arrayOf 0, nullString 0 |
| record-create-none | vanilla-native | 5 | 0.101 | 0.132 | 0.176 | record-create-none 42683cc | -0.027 | 0.79x | 0.81x | 1 | nullBool 0, Record 1, boundaryCalls 2, recordSets 3, recordReads 0, nullString 0, nullInt 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullFloat 0 |
| record-create-none | vanilla-plain | 5 | 0.099 | 0.123 | 0.188 | record-create-none 42683cc | -0.029 | 0.77x | 0.76x | 1 | nullBool 0, boundaryCalls 2, recordSets 3, fieldReads 0, nullInt 0, Record 1, recordReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0 |
| record-create-wide | 42683cc | 5 | 0.561 | 0.795 | 1.010 | - | - | - | - | 2 | arrayOf 0, nullString 0, nullBool 0, boundaryCalls 2, recordSets 19, fieldReads 67, nullInt 0, nullFloat 0, Record 1, recordReads 22, DynamicModel 0 |
| record-create-wide | worktree | 5 | 0.563 | 0.734 | 1.087 | record-create-wide 42683cc | 0.002 | 1.00x | 0.92x | 2 | recordSets 19, fieldReads 67, DynamicModel 0, arrayOf 0, nullString 0, Record 1, boundaryCalls 2, recordReads 22, nullInt 0, nullFloat 0, nullBool 0 |
| record-create-wide | vanilla-native | 5 | 0.297 | 0.385 | 0.481 | record-create-wide 42683cc | -0.264 | 0.53x | 0.48x | 2 | boundaryCalls 2, recordSets 19, recordReads 0, nullInt 0, nullFloat 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullBool 0, Record 1 |
| record-create-wide | vanilla-plain | 5 | 0.367 | 0.451 | 0.589 | record-create-wide 42683cc | -0.194 | 0.65x | 0.57x | 2 | boundaryCalls 2, recordSets 19, DynamicModel 0, nullInt 0, nullBool 0, Record 1, recordReads 22, fieldReads 0, arrayOf 0, nullString 0, nullFloat 0 |
| record-create-wide-native | 42683cc | 5 | 0.356 | 0.498 | 0.703 | - | - | - | - | 2 | nullFloat 0, nullBool 0, Record 1, recordSets 19, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, boundaryCalls 2 |
| record-create-wide-native | worktree | 5 | 0.354 | 0.442 | 0.628 | record-create-wide-native 42683cc | -0.002 | 1.00x | 0.89x | 2 | recordReads 0, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, fieldReads 0, nullString 0, Record 1, boundaryCalls 2, recordSets 19 |
| record-create-wide-native | vanilla-native | 5 | 0.295 | 0.383 | 0.606 | record-create-wide-native 42683cc | -0.061 | 0.83x | 0.77x | 2 | recordSets 19, recordReads 0, fieldReads 0, DynamicModel 0, nullFloat 0, Record 1, boundaryCalls 2, arrayOf 0, nullString 0, nullInt 0, nullBool 0 |
| record-create-wide-native | vanilla-plain | 5 | 0.305 | 0.443 | 0.566 | record-create-wide-native 42683cc | -0.050 | 0.86x | 0.89x | 2 | boundaryCalls 2, recordSets 19, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 1 |
| record-create-wide-none | 42683cc | 5 | 0.362 | 0.475 | 0.571 | - | - | - | - | 2 | recordSets 19, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, Record 1, boundaryCalls 2, recordReads 0, fieldReads 0, nullInt 0 |
| record-create-wide-none | worktree | 5 | 0.361 | 0.457 | 0.637 | record-create-wide-none 42683cc | -0.000 | 1.00x | 0.96x | 2 | recordSets 19, recordReads 0, fieldReads 0, nullInt 0, nullBool 0, Record 1, boundaryCalls 2, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0 |
| record-create-wide-none | vanilla-native | 5 | 0.294 | 0.370 | 0.476 | record-create-wide-none 42683cc | -0.067 | 0.81x | 0.78x | 2 | nullString 0, nullFloat 0, boundaryCalls 2, recordSets 19, fieldReads 0, DynamicModel 0, nullInt 0, nullBool 0, Record 1, recordReads 0, arrayOf 0 |
| record-create-wide-none | vanilla-plain | 5 | 0.296 | 0.372 | 0.453 | record-create-wide-none 42683cc | -0.065 | 0.82x | 0.78x | 2 | recordSets 19, recordReads 0, fieldReads 0, nullFloat 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullBool 0, Record 1, boundaryCalls 2 |
| record-update | 42683cc | 5 | 0.271 | 0.384 | 0.371 | - | - | - | - | 2 | recordSets 1, fieldReads 16, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, recordReads 6, nullString 0, Record 0, boundaryCalls 2 |
| record-update | worktree | 5 | 0.279 | 0.395 | 0.403 | record-update 42683cc | 0.008 | 1.03x | 1.03x | 2 | recordSets 1, recordReads 6, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 2, fieldReads 16, nullInt 0 |
| record-update | vanilla-native | 5 | 0.165 | 0.254 | 0.240 | record-update 42683cc | -0.107 | 0.61x | 0.66x | 2 | Record 0, boundaryCalls 2, recordReads 0, arrayOf 0, nullString 0, nullBool 0, recordSets 1, fieldReads 0, DynamicModel 0, nullInt 0, nullFloat 0 |
| record-update | vanilla-plain | 5 | 0.178 | 0.265 | 0.269 | record-update 42683cc | -0.093 | 0.66x | 0.69x | 2 | DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullBool 0, Record 0, recordReads 6, fieldReads 0, nullFloat 0, boundaryCalls 2, recordSets 1 |
| record-update-native | 42683cc | 5 | 0.200 | 0.291 | 0.273 | - | - | - | - | 2 | recordSets 1, recordReads 0, nullString 0, nullInt 0, Record 0, boundaryCalls 2, fieldReads 0, DynamicModel 0, arrayOf 0, nullFloat 0, nullBool 0 |
| record-update-native | worktree | 5 | 0.202 | 0.298 | 0.286 | record-update-native 42683cc | 0.003 | 1.01x | 1.02x | 2 | nullFloat 0, nullBool 0, Record 0, boundaryCalls 2, recordSets 1, DynamicModel 0, nullString 0, recordReads 0, fieldReads 0, arrayOf 0, nullInt 0 |
| record-update-native | vanilla-native | 5 | 0.177 | 0.264 | 0.262 | record-update-native 42683cc | -0.022 | 0.89x | 0.91x | 2 | nullBool 0, Record 0, boundaryCalls 2, recordSets 1, DynamicModel 0, nullInt 0, nullFloat 0, recordReads 0, fieldReads 0, arrayOf 0, nullString 0 |
| record-update-native | vanilla-plain | 5 | 0.174 | 0.263 | 0.242 | record-update-native 42683cc | -0.026 | 0.87x | 0.90x | 2 | DynamicModel 0, arrayOf 0, Record 0, boundaryCalls 2, fieldReads 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, recordSets 1, recordReads 0 |
| record-update-none | 42683cc | 5 | 0.203 | 0.290 | 0.298 | - | - | - | - | 2 | recordSets 1, recordReads 0, arrayOf 0, nullFloat 0, nullBool 0, Record 0, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, boundaryCalls 2 |
| record-update-none | worktree | 5 | 0.211 | 0.306 | 0.285 | record-update-none 42683cc | 0.008 | 1.04x | 1.05x | 2 | recordReads 0, fieldReads 0, arrayOf 0, nullInt 0, boundaryCalls 2, recordSets 1, DynamicModel 0, nullString 0, nullFloat 0, nullBool 0, Record 0 |
| record-update-none | vanilla-native | 5 | 0.177 | 0.271 | 0.276 | record-update-none 42683cc | -0.025 | 0.88x | 0.93x | 2 | recordReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, Record 0, boundaryCalls 2, recordSets 1, fieldReads 0, nullBool 0 |
| record-update-none | vanilla-plain | 5 | 0.177 | 0.272 | 0.252 | record-update-none 42683cc | -0.026 | 0.87x | 0.94x | 2 | fieldReads 0, DynamicModel 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 2, recordSets 1, recordReads 0, arrayOf 0, nullString 0, Record 0 |
| record-update-wide | 42683cc | 5 | 0.625 | 0.985 | 0.899 | - | - | - | - | 3 | Record 0, boundaryCalls 2, arrayOf 0, nullString 0, recordSets 3, recordReads 22, fieldReads 67, DynamicModel 0, nullInt 0, nullFloat 0, nullBool 0 |
| record-update-wide | worktree | 5 | 0.622 | 1.014 | 0.939 | record-update-wide 42683cc | -0.002 | 1.00x | 1.03x | 3 | boundaryCalls 2, recordReads 22, fieldReads 67, arrayOf 0, nullInt 0, nullBool 0, Record 0, recordSets 3, DynamicModel 0, nullString 0, nullFloat 0 |
| record-update-wide | vanilla-native | 5 | 0.402 | 0.636 | 0.569 | record-update-wide 42683cc | -0.223 | 0.64x | 0.65x | 3 | DynamicModel 0, nullString 0, nullInt 0, nullBool 0, Record 0, recordSets 3, fieldReads 0, arrayOf 0, nullFloat 0, boundaryCalls 2, recordReads 0 |
| record-update-wide | vanilla-plain | 5 | 0.467 | 0.692 | 0.583 | record-update-wide 42683cc | -0.158 | 0.75x | 0.70x | 3 | recordReads 22, fieldReads 0, DynamicModel 0, nullString 0, nullBool 0, arrayOf 0, nullInt 0, nullFloat 0, Record 0, boundaryCalls 2, recordSets 3 |
| record-update-wide-native | 42683cc | 5 | 0.447 | 0.663 | 0.549 | - | - | - | - | 3 | boundaryCalls 2, recordReads 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, Record 0, recordSets 3, fieldReads 0, DynamicModel 0, nullInt 0 |
| record-update-wide-native | worktree | 5 | 0.443 | 0.691 | 0.633 | record-update-wide-native 42683cc | -0.004 | 0.99x | 1.04x | 3 | nullBool 0, Record 0, recordSets 3, recordReads 0, fieldReads 0, nullInt 0, nullFloat 0, boundaryCalls 2, DynamicModel 0, arrayOf 0, nullString 0 |
| record-update-wide-native | vanilla-native | 5 | 0.398 | 0.684 | 0.553 | record-update-wide-native 42683cc | -0.048 | 0.89x | 1.03x | 3 | recordSets 3, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, boundaryCalls 2, nullBool 0, Record 0 |
| record-update-wide-native | vanilla-plain | 5 | 0.403 | 0.602 | 0.498 | record-update-wide-native 42683cc | -0.043 | 0.90x | 0.91x | 3 | arrayOf 0, nullString 0, nullFloat 0, boundaryCalls 2, recordSets 3, recordReads 0, DynamicModel 0, nullInt 0, nullBool 0, Record 0, fieldReads 0 |
| record-update-wide-none | 42683cc | 5 | 0.434 | 0.680 | 0.584 | - | - | - | - | 3 | DynamicModel 0, nullString 0, nullFloat 0, boundaryCalls 2, recordSets 3, recordReads 0, arrayOf 0, nullInt 0, nullBool 0, Record 0, fieldReads 0 |
| record-update-wide-none | worktree | 5 | 0.440 | 0.694 | 0.567 | record-update-wide-none 42683cc | 0.006 | 1.01x | 1.02x | 3 | recordReads 0, nullString 0, nullInt 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 2, recordSets 3 |
| record-update-wide-none | vanilla-native | 5 | 0.404 | 0.621 | 0.545 | record-update-wide-none 42683cc | -0.030 | 0.93x | 0.91x | 3 | recordSets 3, recordReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, boundaryCalls 2, fieldReads 0, nullBool 0, Record 0 |
| record-update-wide-none | vanilla-plain | 5 | 0.394 | 0.635 | 0.514 | record-update-wide-none 42683cc | -0.040 | 0.91x | 0.93x | 3 | boundaryCalls 2, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, Record 0, recordSets 3, recordReads 0, fieldReads 0, nullFloat 0, nullBool 0 |
| record-save | 42683cc | 5 | 0.152 | 0.234 | 0.283 | - | - | - | - | 1 | nullInt 0, recordSets 1, recordReads 7, arrayOf 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 1, fieldReads 16, DynamicModel 0, nullString 0 |
| record-save | worktree | 5 | 0.154 | 0.237 | 0.259 | record-save 42683cc | 0.002 | 1.01x | 1.01x | 1 | boundaryCalls 1, recordSets 1, fieldReads 16, DynamicModel 0, arrayOf 0, nullInt 0, nullBool 0, Record 0, recordReads 7, nullString 0, nullFloat 0 |
| record-save | vanilla-native | 5 | 0.070 | 0.115 | 0.143 | record-save 42683cc | -0.082 | 0.46x | 0.49x | 1 | arrayOf 0, nullFloat 0, nullBool 0, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, Record 0, boundaryCalls 1, recordSets 1, recordReads 0 |
| record-save | vanilla-plain | 5 | 0.089 | 0.137 | 0.154 | record-save 42683cc | -0.063 | 0.58x | 0.59x | 1 | nullBool 0, recordReads 6, fieldReads 0, DynamicModel 0, nullFloat 0, Record 0, boundaryCalls 1, recordSets 1, arrayOf 0, nullString 0, nullInt 0 |
| record-save-native | 42683cc | 5 | 0.102 | 0.176 | 0.210 | - | - | - | - | 1 | boundaryCalls 1, recordReads 1, fieldReads 0, arrayOf 0, nullInt 0, recordSets 1, DynamicModel 0, nullString 0, nullFloat 0, nullBool 0, Record 0 |
| record-save-native | worktree | 5 | 0.102 | 0.164 | 0.181 | record-save-native 42683cc | 0.001 | 1.01x | 0.93x | 1 | nullInt 0, nullFloat 0, Record 0, fieldReads 0, arrayOf 0, nullString 0, nullBool 0, boundaryCalls 1, recordSets 1, recordReads 1, DynamicModel 0 |
| record-save-native | vanilla-native | 5 | 0.078 | 0.118 | 0.119 | record-save-native 42683cc | -0.023 | 0.77x | 0.67x | 1 | boundaryCalls 1, recordSets 1, recordReads 0, fieldReads 0, arrayOf 0, nullFloat 0, DynamicModel 0, nullString 0, nullInt 0, nullBool 0, Record 0 |
| record-save-native | vanilla-plain | 5 | 0.077 | 0.126 | 0.117 | record-save-native 42683cc | -0.025 | 0.76x | 0.71x | 1 | nullInt 0, boundaryCalls 1, fieldReads 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, Record 0, recordSets 1, recordReads 0, DynamicModel 0 |
| record-save-none | 42683cc | 5 | 0.102 | 0.155 | 0.166 | - | - | - | - | 1 | boundaryCalls 1, recordSets 1, recordReads 1, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, Record 0, arrayOf 0, nullFloat 0, nullBool 0 |
| record-save-none | worktree | 5 | 0.105 | 0.158 | 0.211 | record-save-none 42683cc | 0.003 | 1.03x | 1.02x | 1 | recordReads 1, fieldReads 0, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, recordSets 1, nullString 0, Record 0, boundaryCalls 1 |
| record-save-none | vanilla-native | 5 | 0.078 | 0.123 | 0.124 | record-save-none 42683cc | -0.024 | 0.76x | 0.79x | 1 | nullBool 0, Record 0, boundaryCalls 1, recordSets 1, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, recordReads 0 |
| record-save-none | vanilla-plain | 5 | 0.078 | 0.120 | 0.149 | record-save-none 42683cc | -0.024 | 0.76x | 0.77x | 1 | nullFloat 0, Record 0, recordReads 0, fieldReads 0, nullInt 0, nullBool 0, boundaryCalls 1, recordSets 1, DynamicModel 0, arrayOf 0, nullString 0 |
| record-save-wide | 42683cc | 5 | 0.494 | 0.823 | 0.847 | - | - | - | - | 2 | recordSets 3, recordReads 23, DynamicModel 0, nullFloat 0, Record 0, boundaryCalls 1, fieldReads 67, arrayOf 0, nullString 0, nullInt 0, nullBool 0 |
| record-save-wide | worktree | 5 | 0.490 | 0.820 | 0.770 | record-save-wide 42683cc | -0.004 | 0.99x | 1.00x | 2 | nullBool 0, Record 0, boundaryCalls 1, fieldReads 67, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, recordSets 3, recordReads 23, nullFloat 0 |
| record-save-wide | vanilla-native | 5 | 0.235 | 0.427 | 0.337 | record-save-wide 42683cc | -0.260 | 0.48x | 0.52x | 2 | recordReads 0, fieldReads 0, DynamicModel 0, nullFloat 0, nullBool 0, Record 0, arrayOf 0, nullString 0, nullInt 0, boundaryCalls 1, recordSets 3 |
| record-save-wide | vanilla-plain | 5 | 0.302 | 0.532 | 0.476 | record-save-wide 42683cc | -0.192 | 0.61x | 0.65x | 2 | boundaryCalls 1, recordReads 22, fieldReads 0, arrayOf 0, nullString 0, Record 0, recordSets 3, DynamicModel 0, nullInt 0, nullFloat 0, nullBool 0 |
| record-save-wide-native | 42683cc | 5 | 0.286 | 0.489 | 0.411 | - | - | - | - | 2 | nullFloat 0, Record 0, fieldReads 0, DynamicModel 0, nullInt 0, nullBool 0, boundaryCalls 1, recordSets 3, recordReads 1, arrayOf 0, nullString 0 |
| record-save-wide-native | worktree | 5 | 0.279 | 0.472 | 0.409 | record-save-wide-native 42683cc | -0.007 | 0.98x | 0.97x | 2 | boundaryCalls 1, recordSets 3, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, recordReads 1, fieldReads 0, DynamicModel 0, nullInt 0, Record 0 |
| record-save-wide-native | vanilla-native | 5 | 0.240 | 0.398 | 0.365 | record-save-wide-native 42683cc | -0.046 | 0.84x | 0.81x | 2 | nullString 0, nullFloat 0, Record 0, recordSets 3, nullInt 0, nullBool 0, boundaryCalls 1, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0 |
| record-save-wide-native | vanilla-plain | 5 | 0.243 | 0.464 | 0.387 | record-save-wide-native 42683cc | -0.044 | 0.85x | 0.95x | 2 | boundaryCalls 1, fieldReads 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, recordSets 3, recordReads 0, DynamicModel 0, nullString 0, Record 0 |
| record-save-wide-none | 42683cc | 5 | 0.279 | 0.517 | 0.424 | - | - | - | - | 2 | recordSets 3, recordReads 1, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 1, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, Record 0 |
| record-save-wide-none | worktree | 5 | 0.283 | 0.496 | 0.422 | record-save-wide-none 42683cc | 0.004 | 1.01x | 0.96x | 2 | nullBool 0, recordSets 3, DynamicModel 0, nullString 0, nullInt 0, Record 0, boundaryCalls 1, recordReads 1, fieldReads 0, arrayOf 0, nullFloat 0 |
| record-save-wide-none | vanilla-native | 5 | 0.243 | 0.404 | 0.349 | record-save-wide-none 42683cc | -0.036 | 0.87x | 0.78x | 2 | boundaryCalls 1, recordSets 3, fieldReads 0, DynamicModel 0, arrayOf 0, nullFloat 0, nullBool 0, Record 0, recordReads 0, nullString 0, nullInt 0 |
| record-save-wide-none | vanilla-plain | 5 | 0.230 | 0.444 | 0.403 | record-save-wide-none 42683cc | -0.049 | 0.82x | 0.86x | 2 | arrayOf 0, nullString 0, nullInt 0, nullFloat 0, DynamicModel 0, nullBool 0, Record 0, boundaryCalls 1, recordSets 3, recordReads 0, fieldReads 0 |
| record-tx | 42683cc | 5 | 0.277 | 0.401 | 0.389 | - | - | - | - | 2 | recordReads 6, fieldReads 16, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, boundaryCalls 3, recordSets 1, nullInt 0, Record 0 |
| record-tx | worktree | 5 | 0.274 | 0.400 | 0.380 | record-tx 42683cc | -0.003 | 0.99x | 1.00x | 2 | nullString 0, nullInt 0, nullFloat 0, nullBool 0, recordSets 1, recordReads 6, fieldReads 16, DynamicModel 0, arrayOf 0, Record 0, boundaryCalls 3 |
| record-tx | vanilla-native | 5 | 0.173 | 0.266 | 0.255 | record-tx 42683cc | -0.104 | 0.63x | 0.66x | 2 | DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 3, recordReads 0, nullString 0, recordSets 1, fieldReads 0 |
| record-tx | vanilla-plain | 5 | 0.193 | 0.290 | 0.293 | record-tx 42683cc | -0.084 | 0.70x | 0.72x | 2 | recordReads 6, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, arrayOf 0, nullBool 0, Record 0, boundaryCalls 3, recordSets 1 |
| record-tx-native | 42683cc | 5 | 0.211 | 0.318 | 0.267 | - | - | - | - | 2 | nullBool 0, recordReads 0, DynamicModel 0, nullString 0, Record 0, boundaryCalls 3, recordSets 1, fieldReads 0, arrayOf 0, nullInt 0, nullFloat 0 |
| record-tx-native | worktree | 5 | 0.215 | 0.322 | 0.283 | record-tx-native 42683cc | 0.004 | 1.02x | 1.01x | 2 | arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 3, recordSets 1, recordReads 0, fieldReads 0, DynamicModel 0 |
| record-tx-native | vanilla-native | 5 | 0.183 | 0.265 | 0.249 | record-tx-native 42683cc | -0.029 | 0.86x | 0.83x | 2 | recordSets 1, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 3, recordReads 0, fieldReads 0, DynamicModel 0, nullInt 0 |
| record-tx-native | vanilla-plain | 5 | 0.165 | 0.253 | 0.253 | record-tx-native 42683cc | -0.047 | 0.78x | 0.79x | 2 | boundaryCalls 3, recordReads 0, arrayOf 0, nullFloat 0, Record 0, recordSets 1, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullBool 0 |
| record-tx-none | 42683cc | 5 | 0.206 | 0.307 | 0.309 | - | - | - | - | 2 | nullFloat 0, nullBool 0, Record 0, boundaryCalls 3, recordReads 0, fieldReads 0, arrayOf 0, nullInt 0, recordSets 1, DynamicModel 0, nullString 0 |
| record-tx-none | worktree | 5 | 0.205 | 0.312 | 0.294 | record-tx-none 42683cc | -0.002 | 0.99x | 1.02x | 2 | recordReads 0, fieldReads 0, arrayOf 0, Record 0, boundaryCalls 3, recordSets 1, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0 |
| record-tx-none | vanilla-native | 5 | 0.173 | 0.259 | 0.300 | record-tx-none 42683cc | -0.034 | 0.84x | 0.84x | 2 | nullInt 0, Record 0, arrayOf 0, nullFloat 0, nullBool 0, boundaryCalls 3, recordSets 1, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0 |
| record-tx-none | vanilla-plain | 5 | 0.191 | 0.284 | 0.238 | record-tx-none 42683cc | -0.016 | 0.92x | 0.92x | 2 | nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 3, recordSets 1, DynamicModel 0, recordReads 0, fieldReads 0, arrayOf 0 |
| record-tx-wide | 42683cc | 5 | 0.656 | 1.094 | 0.948 | - | - | - | - | 3 | DynamicModel 0, arrayOf 0, nullFloat 0, nullBool 0, boundaryCalls 3, nullString 0, nullInt 0, Record 0, recordSets 3, recordReads 22, fieldReads 67 |
| record-tx-wide | worktree | 5 | 0.666 | 1.052 | 0.964 | record-tx-wide 42683cc | 0.011 | 1.02x | 0.96x | 3 | arrayOf 0, nullString 0, nullInt 0, nullFloat 0, recordReads 22, nullBool 0, Record 0, boundaryCalls 3, recordSets 3, fieldReads 67, DynamicModel 0 |
| record-tx-wide | vanilla-native | 5 | 0.380 | 0.618 | 0.518 | record-tx-wide 42683cc | -0.275 | 0.58x | 0.56x | 3 | boundaryCalls 3, recordReads 0, fieldReads 0, arrayOf 0, nullString 0, nullInt 0, nullBool 0, Record 0, recordSets 3, DynamicModel 0, nullFloat 0 |
| record-tx-wide | vanilla-plain | 5 | 0.468 | 0.700 | 0.633 | record-tx-wide 42683cc | -0.187 | 0.71x | 0.64x | 3 | boundaryCalls 3, recordReads 22, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, recordSets 3, fieldReads 0, DynamicModel 0, nullInt 0, Record 0 |
| record-tx-wide-native | 42683cc | 5 | 0.428 | 0.701 | 0.552 | - | - | - | - | 3 | boundaryCalls 3, recordReads 0, fieldReads 0, DynamicModel 0, nullInt 0, nullFloat 0, recordSets 3, arrayOf 0, nullString 0, nullBool 0, Record 0 |
| record-tx-wide-native | worktree | 5 | 0.446 | 0.689 | 0.706 | record-tx-wide-native 42683cc | 0.018 | 1.04x | 0.98x | 3 | boundaryCalls 3, recordSets 3, recordReads 0, fieldReads 0, DynamicModel 0, nullInt 0, nullBool 0, arrayOf 0, nullString 0, nullFloat 0, Record 0 |
| record-tx-wide-native | vanilla-native | 5 | 0.368 | 0.652 | 0.539 | record-tx-wide-native 42683cc | -0.060 | 0.86x | 0.93x | 3 | arrayOf 0, nullInt 0, nullFloat 0, boundaryCalls 3, recordReads 0, DynamicModel 0, nullString 0, nullBool 0, Record 0, recordSets 3, fieldReads 0 |
| record-tx-wide-native | vanilla-plain | 5 | 0.398 | 0.665 | 0.528 | record-tx-wide-native 42683cc | -0.030 | 0.93x | 0.95x | 3 | boundaryCalls 3, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, recordSets 3, nullInt 0, Record 0 |
| record-tx-wide-none | 42683cc | 5 | 0.427 | 0.758 | 0.637 | - | - | - | - | 3 | boundaryCalls 3, recordSets 3, fieldReads 0, arrayOf 0, Record 0, recordReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0 |
| record-tx-wide-none | worktree | 5 | 0.436 | 0.712 | 0.600 | record-tx-wide-none 42683cc | 0.010 | 1.02x | 0.94x | 3 | boundaryCalls 3, recordSets 3, recordReads 0, DynamicModel 0, arrayOf 0, nullBool 0, Record 0, fieldReads 0, nullString 0, nullInt 0, nullFloat 0 |
| record-tx-wide-none | vanilla-native | 5 | 0.399 | 0.644 | 0.528 | record-tx-wide-none 42683cc | -0.028 | 0.93x | 0.85x | 3 | boundaryCalls 3, recordSets 3, nullString 0, nullInt 0, nullBool 0, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullFloat 0, Record 0 |
| record-tx-wide-none | vanilla-plain | 5 | 0.380 | 0.680 | 0.473 | record-tx-wide-none 42683cc | -0.046 | 0.89x | 0.90x | 3 | fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 3, recordSets 3, recordReads 0 |

large scale:

| fixture | variant | trials | batch p50 | batch p95 | individual p95 | against | difference p50 | ratio p50 | ratio p95 | statements | calls |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| record-find-1 | 42683cc | 5 | 0.242 | 0.356 | 0.486 | - | - | - | - | 1 | nullInt 0, nullBool 0, boundaryCalls 1, recordReads 6, nullString 0, nullFloat 0, Record 0, recordSets 0, fieldReads 16, DynamicModel 0, arrayOf 0 |
| record-find-1 | worktree | 5 | 0.258 | 0.357 | 0.425 | record-find-1 42683cc | 0.015 | 1.06x | 1.00x | 1 | nullFloat 0, nullBool 0, boundaryCalls 1, recordSets 0, DynamicModel 0, arrayOf 0, Record 0, recordReads 6, fieldReads 16, nullString 0, nullInt 0 |
| record-find-1 | vanilla-native | 5 | 0.059 | 0.099 | 0.148 | record-find-1 42683cc | -0.183 | 0.24x | 0.28x | 1 | recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, boundaryCalls 1, recordSets 0, nullInt 0, Record 0 |
| record-find-1 | vanilla-plain | 5 | 0.084 | 0.131 | 0.161 | record-find-1 42683cc | -0.158 | 0.35x | 0.37x | 1 | recordSets 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullFloat 0, Record 0, boundaryCalls 1, recordReads 6, nullString 0, nullInt 0, nullBool 0 |
| record-find-1-wide | 42683cc | 5 | 0.427 | 0.547 | 0.619 | - | - | - | - | 1 | fieldReads 67, arrayOf 0, nullFloat 0, nullBool 0, boundaryCalls 1, DynamicModel 0, nullString 0, nullInt 0, Record 0, recordSets 0, recordReads 22 |
| record-find-1-wide | worktree | 5 | 0.445 | 0.584 | 0.622 | record-find-1-wide 42683cc | 0.018 | 1.04x | 1.07x | 1 | Record 0, boundaryCalls 1, recordSets 0, recordReads 22, fieldReads 67, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullInt 0, nullBool 0 |
| record-find-1-wide | vanilla-native | 5 | 0.091 | 0.146 | 0.232 | record-find-1-wide 42683cc | -0.336 | 0.21x | 0.27x | 1 | boundaryCalls 1, recordSets 0, recordReads 0, arrayOf 0, nullBool 0, Record 0, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0 |
| record-find-1-wide | vanilla-plain | 5 | 0.183 | 0.247 | 0.267 | record-find-1-wide 42683cc | -0.244 | 0.43x | 0.45x | 1 | nullString 0, nullInt 0, nullFloat 0, Record 0, recordSets 0, recordReads 22, nullBool 0, boundaryCalls 1, fieldReads 0, DynamicModel 0, arrayOf 0 |
| record-find-100 | 42683cc | 5 | 2.286 | 3.124 | 3.848 | - | - | - | - | 1 | boundaryCalls 1, recordSets 0, recordReads 600, fieldReads 16, nullString 0, Record 0, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0 |
| record-find-100 | worktree | 5 | 2.207 | 2.894 | 3.978 | record-find-100 42683cc | -0.080 | 0.97x | 0.93x | 1 | recordReads 600, fieldReads 16, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 1, recordSets 0, Record 0 |
| record-find-100 | vanilla-native | 5 | 0.367 | 0.532 | 0.652 | record-find-100 42683cc | -1.920 | 0.16x | 0.17x | 1 | recordSets 0, fieldReads 0, DynamicModel 0, nullInt 0, nullBool 0, boundaryCalls 1, recordReads 0, arrayOf 0, nullString 0, nullFloat 0, Record 0 |
| record-find-100 | vanilla-plain | 5 | 1.612 | 2.337 | 3.376 | record-find-100 42683cc | -0.675 | 0.70x | 0.75x | 1 | nullInt 0, nullFloat 0, boundaryCalls 1, recordSets 0, nullBool 0, Record 0, recordReads 600, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0 |
| record-find-100-wide | 42683cc | 5 | 7.735 | 10.043 | 11.875 | - | - | - | - | 1 | nullString 0, nullBool 0, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, Record 0, boundaryCalls 1, recordSets 0, recordReads 2200, fieldReads 67 |
| record-find-100-wide | worktree | 5 | 7.444 | 10.142 | 10.195 | record-find-100-wide 42683cc | -0.291 | 0.96x | 1.01x | 1 | nullBool 0, boundaryCalls 1, recordSets 0, DynamicModel 0, arrayOf 0, nullInt 0, Record 0, recordReads 2200, fieldReads 67, nullString 0, nullFloat 0 |
| record-find-100-wide | vanilla-native | 5 | 1.224 | 1.635 | 2.175 | record-find-100-wide 42683cc | -6.511 | 0.16x | 0.16x | 1 | boundaryCalls 1, recordReads 0, fieldReads 0, DynamicModel 0, nullFloat 0, Record 0, recordSets 0, arrayOf 0, nullString 0, nullInt 0, nullBool 0 |
| record-find-100-wide | vanilla-plain | 5 | 5.784 | 7.274 | 8.571 | record-find-100-wide 42683cc | -1.952 | 0.75x | 0.72x | 1 | nullFloat 0, nullBool 0, Record 0, recordSets 0, fieldReads 0, DynamicModel 0, arrayOf 0, boundaryCalls 1, recordReads 2200, nullString 0, nullInt 0 |
| record-create | 42683cc | 5 | 0.166 | 0.318 | 0.297 | - | - | - | - | 1 | boundaryCalls 2, recordSets 3, recordReads 6, fieldReads 16, DynamicModel 0, nullString 0, nullFloat 0, Record 1, arrayOf 0, nullInt 0, nullBool 0 |
| record-create | worktree | 5 | 0.171 | 0.338 | 0.295 | record-create 42683cc | 0.004 | 1.03x | 1.06x | 1 | Record 1, boundaryCalls 2, recordReads 6, fieldReads 16, DynamicModel 0, nullInt 0, recordSets 3, arrayOf 0, nullString 0, nullFloat 0, nullBool 0 |
| record-create | vanilla-native | 5 | 0.085 | 0.154 | 0.139 | record-create 42683cc | -0.081 | 0.51x | 0.48x | 1 | recordSets 3, fieldReads 0, DynamicModel 0, arrayOf 0, nullFloat 0, nullBool 0, Record 1, boundaryCalls 2, recordReads 0, nullString 0, nullInt 0 |
| record-create | vanilla-plain | 5 | 0.105 | 0.186 | 0.178 | record-create 42683cc | -0.061 | 0.63x | 0.59x | 1 | Record 1, recordSets 3, arrayOf 0, nullString 0, boundaryCalls 2, recordReads 6, fieldReads 0, DynamicModel 0, nullInt 0, nullFloat 0, nullBool 0 |
| record-create-native | 42683cc | 5 | 0.118 | 0.201 | 0.192 | - | - | - | - | 1 | arrayOf 0, Record 1, fieldReads 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 2, recordSets 3, recordReads 0, DynamicModel 0 |
| record-create-native | worktree | 5 | 0.119 | 0.217 | 0.202 | record-create-native 42683cc | 0.001 | 1.01x | 1.08x | 1 | boundaryCalls 2, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, Record 1, recordSets 3, recordReads 0, fieldReads 0, nullInt 0 |
| record-create-native | vanilla-native | 5 | 0.093 | 0.165 | 0.167 | record-create-native 42683cc | -0.025 | 0.79x | 0.82x | 1 | DynamicModel 0, Record 1, boundaryCalls 2, recordSets 3, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, recordReads 0, fieldReads 0 |
| record-create-native | vanilla-plain | 5 | 0.092 | 0.179 | 0.125 | record-create-native 42683cc | -0.026 | 0.78x | 0.89x | 1 | arrayOf 0, nullFloat 0, nullBool 0, Record 1, boundaryCalls 2, fieldReads 0, nullString 0, nullInt 0, recordSets 3, recordReads 0, DynamicModel 0 |
| record-create-none | 42683cc | 5 | 0.119 | 0.194 | 0.219 | - | - | - | - | 1 | nullBool 0, boundaryCalls 2, recordSets 3, fieldReads 0, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, Record 1, recordReads 0, nullString 0 |
| record-create-none | worktree | 5 | 0.121 | 0.240 | 0.224 | record-create-none 42683cc | 0.001 | 1.01x | 1.23x | 1 | boundaryCalls 2, recordSets 3, recordReads 0, fieldReads 0, nullString 0, nullBool 0, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, Record 1 |
| record-create-none | vanilla-native | 5 | 0.095 | 0.162 | 0.140 | record-create-none 42683cc | -0.025 | 0.79x | 0.83x | 1 | boundaryCalls 2, recordSets 3, recordReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, fieldReads 0, arrayOf 0, Record 1 |
| record-create-none | vanilla-plain | 5 | 0.104 | 0.172 | 0.206 | record-create-none 42683cc | -0.015 | 0.88x | 0.89x | 1 | nullFloat 0, nullBool 0, fieldReads 0, nullString 0, Record 1, boundaryCalls 2, recordSets 3, recordReads 0, DynamicModel 0, arrayOf 0, nullInt 0 |
| record-create-wide | 42683cc | 5 | 0.608 | 0.964 | 0.948 | - | - | - | - | 2 | boundaryCalls 2, recordSets 19, arrayOf 0, nullString 0, nullFloat 0, recordReads 22, fieldReads 67, DynamicModel 0, nullInt 0, nullBool 0, Record 1 |
| record-create-wide | worktree | 5 | 0.583 | 1.133 | 1.000 | record-create-wide 42683cc | -0.025 | 0.96x | 1.18x | 2 | nullInt 0, nullFloat 0, nullBool 0, Record 1, recordReads 22, arrayOf 0, nullString 0, boundaryCalls 2, recordSets 19, fieldReads 67, DynamicModel 0 |
| record-create-wide | vanilla-native | 5 | 0.291 | 0.646 | 0.414 | record-create-wide 42683cc | -0.317 | 0.48x | 0.67x | 2 | nullInt 0, nullFloat 0, Record 1, recordReads 0, fieldReads 0, nullBool 0, boundaryCalls 2, recordSets 19, DynamicModel 0, arrayOf 0, nullString 0 |
| record-create-wide | vanilla-plain | 5 | 0.372 | 0.650 | 0.487 | record-create-wide 42683cc | -0.236 | 0.61x | 0.67x | 2 | fieldReads 0, arrayOf 0, nullString 0, nullInt 0, Record 1, boundaryCalls 2, recordSets 19, recordReads 22, DynamicModel 0, nullFloat 0, nullBool 0 |
| record-create-wide-native | 42683cc | 5 | 0.371 | 0.664 | 0.611 | - | - | - | - | 2 | recordReads 0, arrayOf 0, nullString 0, nullInt 0, fieldReads 0, DynamicModel 0, nullFloat 0, nullBool 0, Record 1, boundaryCalls 2, recordSets 19 |
| record-create-wide-native | worktree | 5 | 0.361 | 0.678 | 0.635 | record-create-wide-native 42683cc | -0.010 | 0.97x | 1.02x | 2 | DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, Record 1, recordSets 19, recordReads 0, arrayOf 0, nullBool 0, boundaryCalls 2, fieldReads 0 |
| record-create-wide-native | vanilla-native | 5 | 0.308 | 0.578 | 0.420 | record-create-wide-native 42683cc | -0.063 | 0.83x | 0.87x | 2 | boundaryCalls 2, recordSets 19, recordReads 0, arrayOf 0, nullString 0, nullInt 0, Record 1, fieldReads 0, DynamicModel 0, nullFloat 0, nullBool 0 |
| record-create-wide-native | vanilla-plain | 5 | 0.306 | 0.523 | 0.488 | record-create-wide-native 42683cc | -0.065 | 0.83x | 0.79x | 2 | Record 1, fieldReads 0, DynamicModel 0, arrayOf 0, nullBool 0, boundaryCalls 2, recordSets 19, recordReads 0, nullString 0, nullInt 0, nullFloat 0 |
| record-create-wide-none | 42683cc | 5 | 0.382 | 0.616 | 0.544 | - | - | - | - | 2 | nullBool 0, Record 1, recordSets 19, recordReads 0, nullString 0, nullFloat 0, boundaryCalls 2, fieldReads 0, DynamicModel 0, arrayOf 0, nullInt 0 |
| record-create-wide-none | worktree | 5 | 0.370 | 0.621 | 0.670 | record-create-wide-none 42683cc | -0.012 | 0.97x | 1.01x | 2 | nullBool 0, Record 1, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, boundaryCalls 2, recordSets 19, nullInt 0 |
| record-create-wide-none | vanilla-native | 5 | 0.294 | 0.574 | 0.530 | record-create-wide-none 42683cc | -0.088 | 0.77x | 0.93x | 2 | nullString 0, nullInt 0, nullFloat 0, Record 1, boundaryCalls 2, recordSets 19, recordReads 0, fieldReads 0, DynamicModel 0, nullBool 0, arrayOf 0 |
| record-create-wide-none | vanilla-plain | 5 | 0.298 | 0.602 | 0.532 | record-create-wide-none 42683cc | -0.084 | 0.78x | 0.98x | 2 | recordSets 19, recordReads 0, fieldReads 0, arrayOf 0, nullString 0, nullFloat 0, boundaryCalls 2, DynamicModel 0, nullInt 0, nullBool 0, Record 1 |
| record-update | 42683cc | 5 | 0.279 | 0.421 | 0.401 | - | - | - | - | 2 | nullFloat 0, nullBool 0, boundaryCalls 2, fieldReads 16, nullString 0, nullInt 0, Record 0, recordSets 1, recordReads 6, DynamicModel 0, arrayOf 0 |
| record-update | worktree | 5 | 0.277 | 0.445 | 0.386 | record-update 42683cc | -0.002 | 0.99x | 1.06x | 2 | nullInt 0, nullBool 0, Record 0, recordSets 1, recordReads 6, DynamicModel 0, nullString 0, nullFloat 0, boundaryCalls 2, fieldReads 16, arrayOf 0 |
| record-update | vanilla-native | 5 | 0.171 | 0.280 | 0.238 | record-update 42683cc | -0.108 | 0.61x | 0.67x | 2 | recordReads 0, fieldReads 0, nullBool 0, Record 0, boundaryCalls 2, recordSets 1, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0 |
| record-update | vanilla-plain | 5 | 0.199 | 0.296 | 0.277 | record-update 42683cc | -0.079 | 0.72x | 0.70x | 2 | recordReads 6, fieldReads 0, arrayOf 0, nullFloat 0, Record 0, boundaryCalls 2, recordSets 1, DynamicModel 0, nullString 0, nullInt 0, nullBool 0 |
| record-update-native | 42683cc | 5 | 0.226 | 0.329 | 0.300 | - | - | - | - | 2 | nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 2, recordSets 1, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0, Record 0, arrayOf 0 |
| record-update-native | worktree | 5 | 0.221 | 0.347 | 0.300 | record-update-native 42683cc | -0.005 | 0.98x | 1.06x | 2 | nullBool 0, Record 0, boundaryCalls 2, fieldReads 0, nullInt 0, recordSets 1, recordReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0 |
| record-update-native | vanilla-native | 5 | 0.182 | 0.300 | 0.266 | record-update-native 42683cc | -0.044 | 0.81x | 0.91x | 2 | arrayOf 0, nullFloat 0, recordReads 0, DynamicModel 0, nullString 0, nullInt 0, nullBool 0, Record 0, boundaryCalls 2, recordSets 1, fieldReads 0 |
| record-update-native | vanilla-plain | 5 | 0.186 | 0.300 | 0.263 | record-update-native 42683cc | -0.040 | 0.82x | 0.91x | 2 | boundaryCalls 2, recordSets 1, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullInt 0, nullBool 0, Record 0 |
| record-update-none | 42683cc | 5 | 0.217 | 0.310 | 0.293 | - | - | - | - | 2 | boundaryCalls 2, recordSets 1, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, Record 0, recordReads 0, fieldReads 0, DynamicModel 0, nullBool 0 |
| record-update-none | worktree | 5 | 0.231 | 0.328 | 0.319 | record-update-none 42683cc | 0.014 | 1.06x | 1.06x | 2 | nullString 0, nullFloat 0, nullBool 0, DynamicModel 0, nullInt 0, Record 0, boundaryCalls 2, recordSets 1, recordReads 0, fieldReads 0, arrayOf 0 |
| record-update-none | vanilla-native | 5 | 0.199 | 0.321 | 0.260 | record-update-none 42683cc | -0.018 | 0.92x | 1.04x | 2 | recordSets 1, fieldReads 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 2, recordReads 0, DynamicModel 0, Record 0 |
| record-update-none | vanilla-plain | 5 | 0.195 | 0.293 | 0.232 | record-update-none 42683cc | -0.022 | 0.90x | 0.94x | 2 | nullBool 0, Record 0, recordReads 0, arrayOf 0, nullString 0, nullFloat 0, boundaryCalls 2, recordSets 1, fieldReads 0, DynamicModel 0, nullInt 0 |
| record-update-wide | 42683cc | 5 | 0.670 | 1.361 | 0.977 | - | - | - | - | 3 | nullBool 0, Record 0, boundaryCalls 2, recordSets 3, recordReads 22, arrayOf 0, nullInt 0, nullFloat 0, fieldReads 67, DynamicModel 0, nullString 0 |
| record-update-wide | worktree | 5 | 0.670 | 1.376 | 1.033 | record-update-wide 42683cc | -0.000 | 1.00x | 1.01x | 3 | nullFloat 0, Record 0, boundaryCalls 2, recordSets 3, recordReads 22, fieldReads 67, DynamicModel 0, nullString 0, nullBool 0, arrayOf 0, nullInt 0 |
| record-update-wide | vanilla-native | 5 | 0.411 | 0.826 | 0.511 | record-update-wide 42683cc | -0.259 | 0.61x | 0.61x | 3 | boundaryCalls 2, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0, nullFloat 0, Record 0, recordSets 3, arrayOf 0, nullInt 0, nullBool 0 |
| record-update-wide | vanilla-plain | 5 | 0.470 | 0.973 | 0.701 | record-update-wide 42683cc | -0.200 | 0.70x | 0.71x | 3 | arrayOf 0, nullInt 0, nullBool 0, recordSets 3, recordReads 22, DynamicModel 0, nullString 0, nullFloat 0, Record 0, boundaryCalls 2, fieldReads 0 |
| record-update-wide-native | 42683cc | 5 | 0.457 | 0.848 | 0.646 | - | - | - | - | 3 | recordReads 0, fieldReads 0, arrayOf 0, nullInt 0, nullFloat 0, boundaryCalls 2, recordSets 3, DynamicModel 0, nullString 0, nullBool 0, Record 0 |
| record-update-wide-native | worktree | 5 | 0.464 | 0.935 | 0.624 | record-update-wide-native 42683cc | 0.007 | 1.02x | 1.10x | 3 | recordSets 3, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullInt 0, nullBool 0, Record 0, boundaryCalls 2 |
| record-update-wide-native | vanilla-native | 5 | 0.408 | 1.017 | 0.526 | record-update-wide-native 42683cc | -0.048 | 0.89x | 1.20x | 3 | nullFloat 0, nullBool 0, Record 0, boundaryCalls 2, recordSets 3, arrayOf 0, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0 |
| record-update-wide-native | vanilla-plain | 5 | 0.417 | 0.809 | 0.549 | record-update-wide-native 42683cc | -0.039 | 0.91x | 0.95x | 3 | recordSets 3, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 2 |
| record-update-wide-none | 42683cc | 5 | 0.449 | 0.936 | 0.656 | - | - | - | - | 3 | nullString 0, nullFloat 0, nullInt 0, nullBool 0, Record 0, boundaryCalls 2, recordSets 3, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0 |
| record-update-wide-none | worktree | 5 | 0.468 | 0.900 | 0.592 | record-update-wide-none 42683cc | 0.019 | 1.04x | 0.96x | 3 | recordSets 3, recordReads 0, fieldReads 0, DynamicModel 0, nullBool 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, Record 0, boundaryCalls 2 |
| record-update-wide-none | vanilla-native | 5 | 0.414 | 0.784 | 0.538 | record-update-wide-none 42683cc | -0.035 | 0.92x | 0.84x | 3 | nullInt 0, nullFloat 0, nullBool 0, recordSets 3, fieldReads 0, DynamicModel 0, Record 0, boundaryCalls 2, recordReads 0, arrayOf 0, nullString 0 |
| record-update-wide-none | vanilla-plain | 5 | 0.421 | 0.958 | 0.507 | record-update-wide-none 42683cc | -0.028 | 0.94x | 1.02x | 3 | boundaryCalls 2, recordSets 3, nullFloat 0, nullBool 0, Record 0, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0 |
| record-save | 42683cc | 5 | 0.157 | 0.251 | 0.248 | - | - | - | - | 1 | Record 0, boundaryCalls 1, recordReads 7, DynamicModel 0, nullInt 0, nullFloat 0, recordSets 1, fieldReads 16, arrayOf 0, nullString 0, nullBool 0 |
| record-save | worktree | 5 | 0.161 | 0.252 | 0.255 | record-save 42683cc | 0.004 | 1.02x | 1.01x | 1 | Record 0, boundaryCalls 1, arrayOf 0, nullString 0, recordSets 1, recordReads 7, fieldReads 16, DynamicModel 0, nullInt 0, nullFloat 0, nullBool 0 |
| record-save | vanilla-native | 5 | 0.075 | 0.130 | 0.142 | record-save 42683cc | -0.082 | 0.48x | 0.52x | 1 | nullFloat 0, Record 0, arrayOf 0, nullInt 0, nullBool 0, boundaryCalls 1, recordSets 1, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0 |
| record-save | vanilla-plain | 5 | 0.090 | 0.142 | 0.154 | record-save 42683cc | -0.067 | 0.57x | 0.57x | 1 | Record 0, recordSets 1, DynamicModel 0, arrayOf 0, nullInt 0, boundaryCalls 1, recordReads 6, fieldReads 0, nullString 0, nullFloat 0, nullBool 0 |
| record-save-native | 42683cc | 5 | 0.106 | 0.176 | 0.182 | - | - | - | - | 1 | fieldReads 0, DynamicModel 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 1, recordSets 1, recordReads 1, arrayOf 0, nullString 0, Record 0 |
| record-save-native | worktree | 5 | 0.107 | 0.163 | 0.188 | record-save-native 42683cc | 0.001 | 1.01x | 0.92x | 1 | recordSets 1, recordReads 1, fieldReads 0, arrayOf 0, nullString 0, nullInt 0, nullBool 0, Record 0, boundaryCalls 1, DynamicModel 0, nullFloat 0 |
| record-save-native | vanilla-native | 5 | 0.080 | 0.128 | 0.155 | record-save-native 42683cc | -0.026 | 0.75x | 0.73x | 1 | fieldReads 0, DynamicModel 0, arrayOf 0, nullInt 0, Record 0, recordReads 0, nullString 0, nullFloat 0, nullBool 0, boundaryCalls 1, recordSets 1 |
| record-save-native | vanilla-plain | 5 | 0.078 | 0.146 | 0.152 | record-save-native 42683cc | -0.028 | 0.74x | 0.83x | 1 | boundaryCalls 1, recordSets 1, nullInt 0, nullFloat 0, nullBool 0, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, Record 0 |
| record-save-none | 42683cc | 5 | 0.105 | 0.172 | 0.186 | - | - | - | - | 1 | nullString 0, nullFloat 0, Record 0, boundaryCalls 1, recordSets 1, fieldReads 0, DynamicModel 0, nullInt 0, nullBool 0, recordReads 1, arrayOf 0 |
| record-save-none | worktree | 5 | 0.108 | 0.175 | 0.228 | record-save-none 42683cc | 0.003 | 1.02x | 1.01x | 1 | Record 0, recordReads 1, DynamicModel 0, nullString 0, boundaryCalls 1, recordSets 1, fieldReads 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0 |
| record-save-none | vanilla-native | 5 | 0.081 | 0.137 | 0.149 | record-save-none 42683cc | -0.024 | 0.77x | 0.80x | 1 | recordReads 0, DynamicModel 0, arrayOf 0, nullString 0, boundaryCalls 1, fieldReads 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, recordSets 1 |
| record-save-none | vanilla-plain | 5 | 0.082 | 0.134 | 0.156 | record-save-none 42683cc | -0.023 | 0.78x | 0.78x | 1 | boundaryCalls 1, recordSets 1, fieldReads 0, nullInt 0, nullFloat 0, nullBool 0, recordReads 0, DynamicModel 0, arrayOf 0, nullString 0, Record 0 |
| record-save-wide | 42683cc | 5 | 0.515 | 1.028 | 0.703 | - | - | - | - | 2 | recordSets 3, fieldReads 67, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, boundaryCalls 1, recordReads 23, nullInt 0, nullBool 0, Record 0 |
| record-save-wide | worktree | 5 | 0.516 | 1.088 | 0.798 | record-save-wide 42683cc | 0.001 | 1.00x | 1.06x | 2 | boundaryCalls 1, recordSets 3, recordReads 23, fieldReads 67, DynamicModel 0, nullInt 0, nullBool 0, Record 0, arrayOf 0, nullString 0, nullFloat 0 |
| record-save-wide | vanilla-native | 5 | 0.255 | 0.631 | 0.362 | record-save-wide 42683cc | -0.261 | 0.49x | 0.61x | 2 | boundaryCalls 1, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, recordSets 3, recordReads 0, fieldReads 0, Record 0 |
| record-save-wide | vanilla-plain | 5 | 0.316 | 0.734 | 0.501 | record-save-wide 42683cc | -0.199 | 0.61x | 0.71x | 2 | fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, Record 0, boundaryCalls 1, recordSets 3, recordReads 22, arrayOf 0, nullFloat 0, nullBool 0 |
| record-save-wide-native | 42683cc | 5 | 0.293 | 1.048 | 0.443 | - | - | - | - | 2 | Record 0, boundaryCalls 1, recordReads 1, fieldReads 0, nullInt 0, recordSets 3, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0 |
| record-save-wide-native | worktree | 5 | 0.301 | 0.965 | 0.483 | record-save-wide-native 42683cc | 0.008 | 1.03x | 0.92x | 2 | nullFloat 0, Record 0, boundaryCalls 1, recordSets 3, nullString 0, nullInt 0, nullBool 0, recordReads 1, fieldReads 0, DynamicModel 0, arrayOf 0 |
| record-save-wide-native | vanilla-native | 5 | 0.243 | 0.616 | 0.355 | record-save-wide-native 42683cc | -0.050 | 0.83x | 0.59x | 2 | nullFloat 0, nullBool 0, boundaryCalls 1, arrayOf 0, Record 0, recordSets 3, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0 |
| record-save-wide-native | vanilla-plain | 5 | 0.249 | 0.773 | 0.380 | record-save-wide-native 42683cc | -0.044 | 0.85x | 0.74x | 2 | fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullBool 0, boundaryCalls 1, recordReads 0, arrayOf 0, nullFloat 0, Record 0, recordSets 3 |
| record-save-wide-none | 42683cc | 5 | 0.289 | 0.702 | 0.404 | - | - | - | - | 2 | recordReads 1, fieldReads 0, arrayOf 0, nullInt 0, nullFloat 0, boundaryCalls 1, DynamicModel 0, nullString 0, nullBool 0, Record 0, recordSets 3 |
| record-save-wide-none | worktree | 5 | 0.294 | 0.757 | 0.441 | record-save-wide-none 42683cc | 0.004 | 1.02x | 1.08x | 2 | DynamicModel 0, arrayOf 0, nullString 0, recordReads 1, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 1, recordSets 3, fieldReads 0 |
| record-save-wide-none | vanilla-native | 5 | 0.249 | 0.789 | 0.379 | record-save-wide-none 42683cc | -0.040 | 0.86x | 1.12x | 2 | recordReads 0, fieldReads 0, nullString 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 1, recordSets 3, DynamicModel 0, arrayOf 0, nullInt 0 |
| record-save-wide-none | vanilla-plain | 5 | 0.241 | 0.618 | 0.394 | record-save-wide-none 42683cc | -0.048 | 0.83x | 0.88x | 2 | recordReads 0, arrayOf 0, nullInt 0, nullFloat 0, Record 0, boundaryCalls 1, fieldReads 0, DynamicModel 0, nullString 0, nullBool 0, recordSets 3 |
| record-tx | 42683cc | 5 | 0.309 | 0.438 | 0.415 | - | - | - | - | 2 | boundaryCalls 3, recordSets 1, recordReads 6, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, fieldReads 16, nullInt 0, Record 0 |
| record-tx | worktree | 5 | 0.290 | 0.438 | 0.378 | record-tx 42683cc | -0.019 | 0.94x | 1.00x | 2 | recordSets 1, recordReads 6, fieldReads 16, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, boundaryCalls 3, nullInt 0, nullBool 0, Record 0 |
| record-tx | vanilla-native | 5 | 0.201 | 0.298 | 0.252 | record-tx 42683cc | -0.108 | 0.65x | 0.68x | 2 | recordSets 1, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 3, nullString 0, Record 0 |
| record-tx | vanilla-plain | 5 | 0.224 | 0.312 | 0.302 | record-tx 42683cc | -0.085 | 0.73x | 0.71x | 2 | DynamicModel 0, arrayOf 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 3, recordSets 1, recordReads 6, nullString 0, nullInt 0, fieldReads 0 |
| record-tx-native | 42683cc | 5 | 0.210 | 0.323 | 0.314 | - | - | - | - | 2 | nullInt 0, nullFloat 0, nullBool 0, recordSets 1, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, Record 0, boundaryCalls 3, recordReads 0 |
| record-tx-native | worktree | 5 | 0.218 | 0.326 | 0.296 | record-tx-native 42683cc | 0.008 | 1.04x | 1.01x | 2 | recordSets 1, recordReads 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 3, fieldReads 0, DynamicModel 0, nullInt 0 |
| record-tx-native | vanilla-native | 5 | 0.181 | 0.287 | 0.255 | record-tx-native 42683cc | -0.030 | 0.86x | 0.89x | 2 | recordSets 1, arrayOf 0, nullInt 0, boundaryCalls 3, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0, nullFloat 0, nullBool 0, Record 0 |
| record-tx-native | vanilla-plain | 5 | 0.172 | 0.289 | 0.253 | record-tx-native 42683cc | -0.038 | 0.82x | 0.89x | 2 | fieldReads 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 3, recordSets 1, recordReads 0, DynamicModel 0, Record 0 |
| record-tx-none | 42683cc | 5 | 0.217 | 0.322 | 0.302 | - | - | - | - | 2 | boundaryCalls 3, recordSets 1, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, recordReads 0, arrayOf 0, Record 0 |
| record-tx-none | worktree | 5 | 0.228 | 0.344 | 0.319 | record-tx-none 42683cc | 0.011 | 1.05x | 1.07x | 2 | recordSets 1, recordReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, fieldReads 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 3 |
| record-tx-none | vanilla-native | 5 | 0.194 | 0.308 | 0.259 | record-tx-none 42683cc | -0.023 | 0.89x | 0.96x | 2 | DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, nullString 0, nullBool 0, Record 0, boundaryCalls 3, recordSets 1, recordReads 0, fieldReads 0 |
| record-tx-none | vanilla-plain | 5 | 0.191 | 0.284 | 0.294 | record-tx-none 42683cc | -0.027 | 0.88x | 0.88x | 2 | recordSets 1, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullBool 0, Record 0, boundaryCalls 3, nullInt 0, nullFloat 0 |
| record-tx-wide | 42683cc | 5 | 0.714 | 1.296 | 1.039 | - | - | - | - | 3 | DynamicModel 0, nullInt 0, nullFloat 0, boundaryCalls 3, recordReads 22, fieldReads 67, arrayOf 0, nullString 0, nullBool 0, Record 0, recordSets 3 |
| record-tx-wide | worktree | 5 | 0.710 | 1.481 | 1.023 | record-tx-wide 42683cc | -0.005 | 0.99x | 1.14x | 3 | Record 0, recordSets 3, recordReads 22, fieldReads 67, DynamicModel 0, nullString 0, nullFloat 0, nullBool 0, boundaryCalls 3, arrayOf 0, nullInt 0 |
| record-tx-wide | vanilla-native | 5 | 0.426 | 0.912 | 0.513 | record-tx-wide 42683cc | -0.288 | 0.60x | 0.70x | 3 | boundaryCalls 3, recordReads 0, fieldReads 0, nullFloat 0, Record 0, recordSets 3, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullBool 0 |
| record-tx-wide | vanilla-plain | 5 | 0.493 | 1.086 | 0.619 | record-tx-wide 42683cc | -0.221 | 0.69x | 0.84x | 3 | DynamicModel 0, nullFloat 0, nullBool 0, boundaryCalls 3, recordReads 22, fieldReads 0, arrayOf 0, nullString 0, nullInt 0, Record 0, recordSets 3 |
| record-tx-wide-native | 42683cc | 5 | 0.477 | 0.957 | 0.658 | - | - | - | - | 3 | boundaryCalls 3, recordSets 3, recordReads 0, fieldReads 0, arrayOf 0, nullString 0, nullInt 0, nullBool 0, DynamicModel 0, nullFloat 0, Record 0 |
| record-tx-wide-native | worktree | 5 | 0.471 | 0.907 | 0.641 | record-tx-wide-native 42683cc | -0.006 | 0.99x | 0.95x | 3 | boundaryCalls 3, recordSets 3, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 0 |
| record-tx-wide-native | vanilla-native | 5 | 0.399 | 0.846 | 0.602 | record-tx-wide-native 42683cc | -0.079 | 0.84x | 0.88x | 3 | arrayOf 0, nullString 0, nullInt 0, nullBool 0, recordSets 3, recordReads 0, fieldReads 0, nullFloat 0, Record 0, boundaryCalls 3, DynamicModel 0 |
| record-tx-wide-native | vanilla-plain | 5 | 0.408 | 1.048 | 0.590 | record-tx-wide-native 42683cc | -0.070 | 0.85x | 1.10x | 3 | Record 0, boundaryCalls 3, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, recordSets 3, nullBool 0 |
| record-tx-wide-none | 42683cc | 5 | 0.462 | 1.151 | 0.673 | - | - | - | - | 3 | nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 3, recordSets 3, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0 |
| record-tx-wide-none | worktree | 5 | 0.460 | 0.872 | 0.640 | record-tx-wide-none 42683cc | -0.002 | 1.00x | 0.76x | 3 | nullInt 0, nullBool 0, Record 0, boundaryCalls 3, recordSets 3, fieldReads 0, nullFloat 0, recordReads 0, DynamicModel 0, arrayOf 0, nullString 0 |
| record-tx-wide-none | vanilla-native | 5 | 0.428 | 0.886 | 0.706 | record-tx-wide-none 42683cc | -0.034 | 0.93x | 0.77x | 3 | boundaryCalls 3, recordSets 3, DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, recordReads 0, fieldReads 0, nullString 0, nullBool 0, Record 0 |
| record-tx-wide-none | vanilla-plain | 5 | 0.407 | 0.938 | 0.636 | record-tx-wide-none 42683cc | -0.055 | 0.88x | 0.82x | 3 | boundaryCalls 3, recordSets 3, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, recordReads 0, arrayOf 0, Record 0 |

Unsupported: none.
Non-equivalent: none.
Within trial noise (the p50 change does not exceed the larger trial range of the two cells): small record-find-1 worktree against record-find-1 42683cc; small record-find-1-wide worktree against record-find-1-wide 42683cc; small record-find-100 worktree against record-find-100 42683cc; small record-find-100-wide worktree against record-find-100-wide 42683cc; small record-create worktree against record-create 42683cc; small record-create-native worktree against record-create-native 42683cc; small record-create-none worktree against record-create-none 42683cc; small record-create-none vanilla-native against record-create-none 42683cc; small record-create-wide worktree against record-create-wide 42683cc; small record-create-wide-native worktree against record-create-wide-native 42683cc; small record-create-wide-none worktree against record-create-wide-none 42683cc; small record-update worktree against record-update 42683cc; small record-update-native worktree against record-update-native 42683cc; small record-update-native vanilla-native against record-update-native 42683cc; small record-update-native vanilla-plain against record-update-native 42683cc; small record-update-none worktree against record-update-none 42683cc; small record-update-none vanilla-native against record-update-none 42683cc; small record-update-wide worktree against record-update-wide 42683cc; small record-update-wide-native worktree against record-update-wide-native 42683cc; small record-update-wide-native vanilla-native against record-update-wide-native 42683cc; small record-update-wide-native vanilla-plain against record-update-wide-native 42683cc; small record-update-wide-none worktree against record-update-wide-none 42683cc; small record-update-wide-none vanilla-native against record-update-wide-none 42683cc; small record-update-wide-none vanilla-plain against record-update-wide-none 42683cc; small record-save worktree against record-save 42683cc; small record-save-native worktree against record-save-native 42683cc; small record-save-none worktree against record-save-none 42683cc; small record-save-wide worktree against record-save-wide 42683cc; small record-save-wide-native worktree against record-save-wide-native 42683cc; small record-save-wide-none worktree against record-save-wide-none 42683cc; small record-tx worktree against record-tx 42683cc; small record-tx-native worktree against record-tx-native 42683cc; small record-tx-native vanilla-native against record-tx-native 42683cc; small record-tx-none worktree against record-tx-none 42683cc; small record-tx-none vanilla-native against record-tx-none 42683cc; small record-tx-none vanilla-plain against record-tx-none 42683cc; small record-tx-wide worktree against record-tx-wide 42683cc; small record-tx-wide-native worktree against record-tx-wide-native 42683cc; small record-tx-wide-native vanilla-native against record-tx-wide-native 42683cc; small record-tx-wide-native vanilla-plain against record-tx-wide-native 42683cc; small record-tx-wide-none worktree against record-tx-wide-none 42683cc; small record-tx-wide-none vanilla-native against record-tx-wide-none 42683cc; small record-tx-wide-none vanilla-plain against record-tx-wide-none 42683cc; large record-find-1 worktree against record-find-1 42683cc; large record-find-1-wide worktree against record-find-1-wide 42683cc; large record-find-100 worktree against record-find-100 42683cc; large record-find-100-wide worktree against record-find-100-wide 42683cc; large record-create worktree against record-create 42683cc; large record-create-native worktree against record-create-native 42683cc; large record-create-none worktree against record-create-none 42683cc; large record-create-none vanilla-native against record-create-none 42683cc; large record-create-none vanilla-plain against record-create-none 42683cc; large record-create-wide worktree against record-create-wide 42683cc; large record-create-wide-native worktree against record-create-wide-native 42683cc; large record-create-wide-none worktree against record-create-wide-none 42683cc; large record-update worktree against record-update 42683cc; large record-update-native worktree against record-update-native 42683cc; large record-update-native vanilla-native against record-update-native 42683cc; large record-update-native vanilla-plain against record-update-native 42683cc; large record-update-none worktree against record-update-none 42683cc; large record-update-none vanilla-native against record-update-none 42683cc; large record-update-none vanilla-plain against record-update-none 42683cc; large record-update-wide worktree against record-update-wide 42683cc; large record-update-wide-native worktree against record-update-wide-native 42683cc; large record-update-wide-none worktree against record-update-wide-none 42683cc; large record-update-wide-none vanilla-native against record-update-wide-none 42683cc; large record-update-wide-none vanilla-plain against record-update-wide-none 42683cc; large record-save worktree against record-save 42683cc; large record-save-native worktree against record-save-native 42683cc; large record-save-none worktree against record-save-none 42683cc; large record-save-wide worktree against record-save-wide 42683cc; large record-save-wide-native worktree against record-save-wide-native 42683cc; large record-save-wide-none worktree against record-save-wide-none 42683cc; large record-save-wide-none vanilla-native against record-save-wide-none 42683cc; large record-tx worktree against record-tx 42683cc; large record-tx-native worktree against record-tx-native 42683cc; large record-tx-native vanilla-native against record-tx-native 42683cc; large record-tx-none worktree against record-tx-none 42683cc; large record-tx-none vanilla-native against record-tx-none 42683cc; large record-tx-none vanilla-plain against record-tx-none 42683cc; large record-tx-wide worktree against record-tx-wide 42683cc; large record-tx-wide-native worktree against record-tx-wide-native 42683cc; large record-tx-wide-native vanilla-plain against record-tx-wide-native 42683cc; large record-tx-wide-none worktree against record-tx-wide-none 42683cc; large record-tx-wide-none vanilla-native against record-tx-wide-none 42683cc; large record-tx-wide-none vanilla-plain against record-tx-wide-none 42683cc.

---

Generated from `results/f006-porting.json` (created 2026-12-19T05:49:41.812Z, protocol 2): 5 paired trials, 200 batches
of about 10 ms and 200 individual executions per trial, clock reading 4 us. Times are ms per operation in the JSVM;
batch p50/p95 are medians over trials of the batch-mean percentiles, individual p95 the median of each trial's single-execution p95. Call counts
come from the separate deterministic check pass, not from the timed runs.

#### Consumer porting on synthetic fixtures: the call shape before porting (an adapter per call) against the Context path after it

Variants: worktree, vanilla-native, vanilla-plain. Fixtures: port-detail-before (synthetic), port-detail (synthetic), port-rename-tx-before (synthetic), port-rename-tx (synthetic).

Synthetic fixtures (port-detail-before, port-detail, port-rename-tx-before, port-rename-tx): no bwr_portal or dazbee source was readable, so the real porting cost and its reproduction are unverified.

small scale:

| fixture | variant | trials | batch p50 | batch p95 | individual p95 | against | difference p50 | ratio p50 | ratio p95 | statements | calls |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| port-detail-before (synthetic) | worktree | 5 | 0.469 | 0.628 | 0.829 | - | - | - | - | 1 | recordSets 0, DynamicModel 1, arrayOf 1, nullInt 0, boundaryCalls 4, recordReads 0, fieldReads 0, nullString 0, nullFloat 0, nullBool 0, Record 0 |
| port-detail-before (synthetic) | vanilla-native | 5 | 0.096 | 0.124 | 0.186 | - | - | - | - | 1 | nullString 0, nullInt 0, DynamicModel 1, nullFloat 0, nullBool 0, Record 0, boundaryCalls 9, recordSets 0, recordReads 0, fieldReads 0, arrayOf 1 |
| port-detail-before (synthetic) | vanilla-plain | 5 | 0.108 | 0.147 | 0.166 | - | - | - | - | 1 | recordSets 0, DynamicModel 1, nullInt 0, nullFloat 0, nullBool 0, Record 0, boundaryCalls 9, recordReads 0, fieldReads 0, arrayOf 1, nullString 0 |
| port-detail (synthetic) | worktree | 5 | 0.481 | 0.609 | 0.881 | port-detail-before worktree | 0.013 | 1.03x | 0.97x | 1 | nullFloat 0, Record 0, recordSets 0, recordReads 0, DynamicModel 1, nullString 0, nullBool 0, boundaryCalls 4, fieldReads 0, arrayOf 1, nullInt 0 |
| port-detail (synthetic) | vanilla-native | 5 | 0.097 | 0.128 | 0.184 | port-detail-before vanilla-native | 0.001 | 1.01x | 1.03x | 1 | nullFloat 0, arrayOf 1, nullBool 0, Record 0, boundaryCalls 9, recordSets 0, recordReads 0, fieldReads 0, DynamicModel 1, nullString 0, nullInt 0 |
| port-detail (synthetic) | vanilla-plain | 5 | 0.103 | 0.136 | 0.171 | port-detail-before vanilla-plain | -0.004 | 0.96x | 0.93x | 1 | boundaryCalls 9, fieldReads 0, nullString 0, nullInt 0, nullFloat 0, Record 0, recordSets 0, recordReads 0, DynamicModel 1, arrayOf 1, nullBool 0 |
| port-rename-tx-before (synthetic) | worktree | 5 | 0.297 | 0.430 | 0.384 | - | - | - | - | 2 | recordSets 1, fieldReads 16, DynamicModel 0, nullString 0, nullInt 0, Record 0, recordReads 6, arrayOf 0, nullFloat 0, nullBool 0, boundaryCalls 3 |
| port-rename-tx-before (synthetic) | vanilla-native | 5 | 0.174 | 0.276 | 0.249 | - | - | - | - | 2 | fieldReads 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0, recordSets 1, recordReads 0, DynamicModel 0, nullInt 0, Record 0, boundaryCalls 3 |
| port-rename-tx-before (synthetic) | vanilla-plain | 5 | 0.207 | 0.296 | 0.301 | - | - | - | - | 2 | nullFloat 0, Record 0, boundaryCalls 3, recordSets 1, recordReads 6, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, nullBool 0, fieldReads 0 |
| port-rename-tx (synthetic) | worktree | 5 | 0.337 | 0.466 | 0.437 | port-rename-tx-before worktree | 0.040 | 1.13x | 1.09x | 2 | boundaryCalls 3, nullInt 0, Record 0, recordSets 1, recordReads 6, fieldReads 16, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0 |
| port-rename-tx (synthetic) | vanilla-native | 5 | 0.183 | 0.277 | 0.262 | port-rename-tx-before vanilla-native | 0.009 | 1.05x | 1.00x | 2 | boundaryCalls 3, DynamicModel 0, arrayOf 0, nullString 0, nullInt 0, Record 0, recordSets 1, recordReads 0, fieldReads 0, nullFloat 0, nullBool 0 |
| port-rename-tx (synthetic) | vanilla-plain | 5 | 0.214 | 0.304 | 0.302 | port-rename-tx-before vanilla-plain | 0.007 | 1.03x | 1.03x | 2 | DynamicModel 0, nullFloat 0, boundaryCalls 3, recordSets 1, arrayOf 0, nullString 0, nullInt 0, nullBool 0, Record 0, recordReads 6, fieldReads 0 |

large scale:

| fixture | variant | trials | batch p50 | batch p95 | individual p95 | against | difference p50 | ratio p50 | ratio p95 | statements | calls |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| port-detail-before (synthetic) | worktree | 5 | 0.492 | 0.725 | 0.960 | - | - | - | - | 1 | arrayOf 1, nullBool 0, fieldReads 0, nullString 0, nullInt 0, nullFloat 0, Record 0, boundaryCalls 4, recordSets 0, recordReads 0, DynamicModel 1 |
| port-detail-before (synthetic) | vanilla-native | 5 | 0.107 | 0.144 | 0.207 | - | - | - | - | 1 | recordSets 0, fieldReads 0, DynamicModel 1, arrayOf 1, nullInt 0, nullFloat 0, recordReads 0, nullString 0, nullBool 0, Record 0, boundaryCalls 9 |
| port-detail-before (synthetic) | vanilla-plain | 5 | 0.115 | 0.152 | 0.224 | - | - | - | - | 1 | arrayOf 1, nullBool 0, Record 0, recordSets 0, fieldReads 0, DynamicModel 1, nullString 0, nullInt 0, nullFloat 0, boundaryCalls 9, recordReads 0 |
| port-detail (synthetic) | worktree | 5 | 0.501 | 0.696 | 1.136 | port-detail-before worktree | 0.009 | 1.02x | 0.96x | 1 | fieldReads 0, DynamicModel 1, arrayOf 1, nullInt 0, nullBool 0, boundaryCalls 4, recordSets 0, recordReads 0, nullString 0, nullFloat 0, Record 0 |
| port-detail (synthetic) | vanilla-native | 5 | 0.104 | 0.138 | 0.213 | port-detail-before vanilla-native | -0.004 | 0.97x | 0.96x | 1 | nullFloat 0, nullBool 0, recordSets 0, recordReads 0, DynamicModel 1, arrayOf 1, nullInt 0, Record 0, boundaryCalls 9, fieldReads 0, nullString 0 |
| port-detail (synthetic) | vanilla-plain | 5 | 0.113 | 0.159 | 0.229 | port-detail-before vanilla-plain | -0.002 | 0.98x | 1.05x | 1 | boundaryCalls 9, recordSets 0, recordReads 0, fieldReads 0, arrayOf 1, nullString 0, nullFloat 0, Record 0, DynamicModel 1, nullInt 0, nullBool 0 |
| port-rename-tx-before (synthetic) | worktree | 5 | 0.306 | 0.450 | 0.385 | - | - | - | - | 2 | recordSets 1, recordReads 6, DynamicModel 0, nullFloat 0, boundaryCalls 3, fieldReads 16, arrayOf 0, nullString 0, nullInt 0, nullBool 0, Record 0 |
| port-rename-tx-before (synthetic) | vanilla-native | 5 | 0.202 | 0.323 | 0.284 | - | - | - | - | 2 | boundaryCalls 3, recordReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, recordSets 1, fieldReads 0, arrayOf 0, Record 0 |
| port-rename-tx-before (synthetic) | vanilla-plain | 5 | 0.222 | 0.343 | 0.311 | - | - | - | - | 2 | nullFloat 0, nullBool 0, Record 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, boundaryCalls 3, recordSets 1, recordReads 6, nullInt 0 |
| port-rename-tx (synthetic) | worktree | 5 | 0.326 | 0.473 | 0.519 | port-rename-tx-before worktree | 0.020 | 1.07x | 1.05x | 2 | DynamicModel 0, nullBool 0, fieldReads 16, arrayOf 0, nullString 0, nullInt 0, nullFloat 0, Record 0, boundaryCalls 3, recordSets 1, recordReads 6 |
| port-rename-tx (synthetic) | vanilla-native | 5 | 0.190 | 0.287 | 0.298 | port-rename-tx-before vanilla-native | -0.012 | 0.94x | 0.89x | 2 | DynamicModel 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 3, recordReads 0, nullString 0, Record 0, recordSets 1, fieldReads 0 |
| port-rename-tx (synthetic) | vanilla-plain | 5 | 0.212 | 0.357 | 0.318 | port-rename-tx-before vanilla-plain | -0.010 | 0.95x | 1.04x | 2 | recordSets 1, recordReads 6, nullString 0, nullFloat 0, Record 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullInt 0, nullBool 0, boundaryCalls 3 |

Unsupported: none.
Non-equivalent: none.
Within trial noise (the p50 change does not exceed the larger trial range of the two cells): small port-detail worktree against port-detail-before worktree; small port-detail vanilla-native against port-detail-before vanilla-native; small port-detail vanilla-plain against port-detail-before vanilla-plain; small port-rename-tx worktree against port-rename-tx-before worktree; small port-rename-tx vanilla-native against port-rename-tx-before vanilla-native; small port-rename-tx vanilla-plain against port-rename-tx-before vanilla-plain; large port-detail worktree against port-detail-before worktree; large port-detail vanilla-native against port-detail-before vanilla-native; large port-detail vanilla-plain against port-detail-before vanilla-plain; large port-rename-tx worktree against port-rename-tx-before worktree; large port-rename-tx vanilla-native against port-rename-tx-before vanilla-native; large port-rename-tx vanilla-plain against port-rename-tx-before vanilla-plain.

---

Generated from `results/f006-fts.json` (created 2026-12-19T05:56:49.368Z, protocol 2): 5 paired trials, 200 batches
of about 10 ms and 200 individual executions per trial, clock reading 4 us. Times are ms per operation in the JSVM;
batch p50/p95 are medians over trials of the batch-mean percentiles, individual p95 the median of each trial's single-execution p95. Call counts
come from the separate deterministic check pass, not from the timed runs.

#### FTS Record path: dbxExp per call, a reused prepared plan and a plan prepared per call, with the prepare and bind stages

Variants: 42683cc, worktree, vanilla-native, vanilla-plain. Fixtures: sx-search-fts-records, fts-records-2, fts-records-prepared-2, fts-records-prepare-each, fts-records-prepared-2~prepare, fts-records-prepared-2~bind.

small scale:

| fixture | variant | trials | batch p50 | batch p95 | individual p95 | against | difference p50 | ratio p50 | ratio p95 | statements | calls |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| sx-search-fts-records | 42683cc | 5 | 0.400 | 0.512 | 0.509 | - | - | - | - | 1 | fieldReads 0, DynamicModel 0, arrayOf 1, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 4, recordSets 0, recordReads 0, nullString 0, Record 1 |
| sx-search-fts-records | worktree | 5 | 0.380 | 0.515 | 0.543 | - | - | - | - | 1 | nullString 0, nullFloat 0, boundaryCalls 4, fieldReads 0, nullInt 0, nullBool 0, Record 1, recordSets 0, recordReads 0, DynamicModel 0, arrayOf 1 |
| sx-search-fts-records | vanilla-native | 5 | 0.277 | 0.374 | 0.387 | - | - | - | - | 1 | nullBool 0, Record 1, boundaryCalls 4, recordSets 0, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 1, nullString 0, nullInt 0, nullFloat 0 |
| sx-search-fts-records | vanilla-plain | 5 | 0.290 | 0.384 | 0.390 | - | - | - | - | 1 | arrayOf 1, nullInt 0, nullBool 0, recordSets 0, recordReads 0, nullString 0, nullFloat 0, Record 1, boundaryCalls 4, fieldReads 0, DynamicModel 0 |
| fts-records-2 | 42683cc | 5 | 0.394 | 0.501 | 0.518 | - | - | - | - | 1 | arrayOf 1, Record 1, boundaryCalls 3, recordSets 0, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, recordReads 0 |
| fts-records-2 | worktree | 5 | 0.383 | 0.496 | 0.511 | - | - | - | - | 1 | nullString 0, nullFloat 0, Record 1, fieldReads 0, nullInt 0, nullBool 0, boundaryCalls 3, recordSets 0, recordReads 0, DynamicModel 0, arrayOf 1 |
| fts-records-2 | vanilla-native | 5 | 0.270 | 0.370 | 0.405 | - | - | - | - | 1 | fieldReads 0, DynamicModel 0, nullInt 0, Record 1, arrayOf 1, nullString 0, nullFloat 0, nullBool 0, boundaryCalls 4, recordSets 0, recordReads 0 |
| fts-records-2 | vanilla-plain | 5 | 0.262 | 0.367 | 0.412 | - | - | - | - | 1 | fieldReads 0, DynamicModel 0, arrayOf 1, nullString 0, nullFloat 0, nullBool 0, Record 1, boundaryCalls 4, recordSets 0, recordReads 0, nullInt 0 |
| fts-records-prepared-2 | 42683cc | 5 | 0.282 | 0.401 | 0.379 | fts-records-2 42683cc | -0.112 | 0.72x | 0.80x | 1 | nullFloat 0, nullBool 0, Record 1, boundaryCalls 3, recordSets 0, fieldReads 0, DynamicModel 0, recordReads 0, arrayOf 1, nullString 0, nullInt 0 |
| fts-records-prepared-2 | worktree | 5 | 0.306 | 0.401 | 0.359 | fts-records-2 worktree | -0.076 | 0.80x | 0.81x | 1 | fieldReads 0, nullString 0, nullFloat 0, nullBool 0, boundaryCalls 3, DynamicModel 0, arrayOf 1, nullInt 0, Record 1, recordSets 0, recordReads 0 |
| fts-records-prepared-2 | vanilla-native | 5 | 0.263 | 0.359 | 0.377 | fts-records-2 vanilla-native | -0.006 | 0.98x | 0.97x | 1 | recordSets 0, recordReads 0, Record 1, boundaryCalls 4, fieldReads 0, DynamicModel 0, arrayOf 1, nullString 0, nullInt 0, nullFloat 0, nullBool 0 |
| fts-records-prepared-2 | vanilla-plain | 5 | 0.261 | 0.362 | 0.419 | fts-records-2 vanilla-plain | -0.000 | 1.00x | 0.99x | 1 | nullBool 0, arrayOf 1, nullString 0, nullFloat 0, Record 1, boundaryCalls 4, recordSets 0, recordReads 0, fieldReads 0, DynamicModel 0, nullInt 0 |
| fts-records-prepare-each | 42683cc | 5 | 0.507 | 0.595 | 0.692 | fts-records-2 42683cc | 0.114 | 1.29x | 1.19x | 1 | nullBool 0, Record 1, boundaryCalls 3, recordSets 0, recordReads 0, DynamicModel 0, arrayOf 1, nullString 0, nullFloat 0, fieldReads 0, nullInt 0 |
| fts-records-prepare-each | worktree | 5 | 0.510 | 0.637 | 0.645 | fts-records-2 worktree | 0.127 | 1.33x | 1.28x | 1 | DynamicModel 0, nullInt 0, nullFloat 0, nullBool 0, Record 1, recordReads 0, arrayOf 1, nullString 0, boundaryCalls 3, recordSets 0, fieldReads 0 |
| fts-records-prepare-each | vanilla-native | 5 | 0.261 | 0.368 | 0.403 | fts-records-2 vanilla-native | -0.009 | 0.97x | 1.00x | 1 | arrayOf 1, nullString 0, nullBool 0, Record 1, recordSets 0, recordReads 0, fieldReads 0, nullInt 0, nullFloat 0, boundaryCalls 4, DynamicModel 0 |
| fts-records-prepare-each | vanilla-plain | 5 | 0.259 | 0.367 | 0.389 | fts-records-2 vanilla-plain | -0.003 | 0.99x | 1.00x | 1 | nullFloat 0, Record 1, recordReads 0, DynamicModel 0, arrayOf 1, nullString 0, nullInt 0, nullBool 0, boundaryCalls 4, recordSets 0, fieldReads 0 |
| fts-records-prepared-2~prepare | 42683cc | 5 | 0.115 | 0.161 | 0.238 | - | - | - | - | - | recordSets 0, recordReads 0, fieldReads 0, arrayOf 0, nullString 0, nullInt 0, nullBool 0, DynamicModel 0, nullFloat 0, Record 0, boundaryCalls 0 |
| fts-records-prepared-2~prepare | worktree | 5 | 0.123 | 0.163 | 0.199 | - | - | - | - | - | boundaryCalls 0, recordSets 0, recordReads 0, fieldReads 0, arrayOf 0, nullInt 0, Record 0, DynamicModel 0, nullString 0, nullFloat 0, nullBool 0 |
| fts-records-prepared-2~bind | 42683cc | 5 | 0.015 | 0.021 | 0.020 | - | - | - | - | - | fieldReads 0, arrayOf 0, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 2, recordSets 0, recordReads 0, DynamicModel 0, nullString 0, Record 0 |
| fts-records-prepared-2~bind | worktree | 5 | 0.015 | 0.020 | 0.043 | - | - | - | - | - | nullFloat 0, Record 0, boundaryCalls 2, recordSets 0, recordReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullBool 0, fieldReads 0, nullInt 0 |

large scale:

| fixture | variant | trials | batch p50 | batch p95 | individual p95 | against | difference p50 | ratio p50 | ratio p95 | statements | calls |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| sx-search-fts-records | 42683cc | 5 | 0.682 | 2.618 | 2.603 | - | - | - | - | 1 | boundaryCalls 4, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 1, nullFloat 0, nullBool 0, recordSets 0, nullString 0, nullInt 0, Record 1 |
| sx-search-fts-records | worktree | 5 | 0.693 | 2.635 | 2.673 | - | - | - | - | 1 | nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 4, recordReads 0, fieldReads 0, nullString 0, Record 1, recordSets 0, DynamicModel 0, arrayOf 1 |
| sx-search-fts-records | vanilla-native | 5 | 0.626 | 2.553 | 2.535 | - | - | - | - | 1 | boundaryCalls 4, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 1, nullInt 0, nullFloat 0, nullBool 0, recordSets 0, nullString 0, Record 1 |
| sx-search-fts-records | vanilla-plain | 5 | 0.615 | 2.585 | 2.470 | - | - | - | - | 1 | Record 1, boundaryCalls 4, recordSets 0, recordReads 0, DynamicModel 0, nullBool 0, fieldReads 0, arrayOf 1, nullString 0, nullInt 0, nullFloat 0 |
| fts-records-2 | 42683cc | 5 | 0.684 | 2.639 | 2.584 | - | - | - | - | 1 | nullFloat 0, Record 1, recordReads 0, DynamicModel 0, nullString 0, nullInt 0, nullBool 0, boundaryCalls 3, recordSets 0, fieldReads 0, arrayOf 1 |
| fts-records-2 | worktree | 5 | 0.687 | 2.670 | 2.613 | - | - | - | - | 1 | nullBool 0, Record 1, boundaryCalls 3, recordSets 0, arrayOf 1, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0 |
| fts-records-2 | vanilla-native | 5 | 0.576 | 2.466 | 2.543 | - | - | - | - | 1 | recordSets 0, recordReads 0, arrayOf 1, nullFloat 0, Record 1, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullBool 0, boundaryCalls 4 |
| fts-records-2 | vanilla-plain | 5 | 0.620 | 2.445 | 2.547 | - | - | - | - | 1 | Record 1, DynamicModel 0, nullString 0, nullBool 0, boundaryCalls 4, recordSets 0, recordReads 0, fieldReads 0, arrayOf 1, nullInt 0, nullFloat 0 |
| fts-records-prepared-2 | 42683cc | 5 | 0.630 | 2.557 | 2.592 | fts-records-2 42683cc | -0.054 | 0.92x | 0.97x | 1 | boundaryCalls 3, recordSets 0, recordReads 0, DynamicModel 0, nullString 0, nullInt 0, nullBool 0, Record 1, fieldReads 0, arrayOf 1, nullFloat 0 |
| fts-records-prepared-2 | worktree | 5 | 0.644 | 2.446 | 2.657 | fts-records-2 worktree | -0.042 | 0.94x | 0.92x | 1 | boundaryCalls 3, arrayOf 1, nullBool 0, Record 1, recordSets 0, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0 |
| fts-records-prepared-2 | vanilla-native | 5 | 0.631 | 2.627 | 2.572 | fts-records-2 vanilla-native | 0.055 | 1.10x | 1.07x | 1 | nullFloat 0, recordSets 0, fieldReads 0, nullString 0, nullBool 0, Record 1, boundaryCalls 4, recordReads 0, DynamicModel 0, arrayOf 1, nullInt 0 |
| fts-records-prepared-2 | vanilla-plain | 5 | 0.621 | 2.587 | 2.592 | fts-records-2 vanilla-plain | 0.001 | 1.00x | 1.06x | 1 | boundaryCalls 4, recordSets 0, fieldReads 0, nullString 0, nullInt 0, nullFloat 0, Record 1, recordReads 0, DynamicModel 0, arrayOf 1, nullBool 0 |
| fts-records-prepare-each | 42683cc | 5 | 0.761 | 2.693 | 2.738 | fts-records-2 42683cc | 0.077 | 1.11x | 1.02x | 1 | fieldReads 0, arrayOf 1, nullBool 0, Record 1, boundaryCalls 3, recordReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, recordSets 0 |
| fts-records-prepare-each | worktree | 5 | 0.772 | 2.801 | 2.660 | fts-records-2 worktree | 0.085 | 1.12x | 1.05x | 1 | arrayOf 1, nullString 0, nullFloat 0, recordSets 0, recordReads 0, fieldReads 0, nullInt 0, nullBool 0, Record 1, boundaryCalls 3, DynamicModel 0 |
| fts-records-prepare-each | vanilla-native | 5 | 0.601 | 2.476 | 2.572 | fts-records-2 vanilla-native | 0.025 | 1.04x | 1.00x | 1 | recordSets 0, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 1, nullInt 0, nullFloat 0, boundaryCalls 4, nullString 0, nullBool 0, Record 1 |
| fts-records-prepare-each | vanilla-plain | 5 | 0.627 | 2.523 | 2.552 | fts-records-2 vanilla-plain | 0.007 | 1.01x | 1.03x | 1 | recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 1, nullBool 0, boundaryCalls 4, recordSets 0, nullString 0, nullInt 0, nullFloat 0, Record 1 |
| fts-records-prepared-2~prepare | 42683cc | 5 | 0.119 | 0.162 | 0.223 | - | - | - | - | - | boundaryCalls 0, recordSets 0, fieldReads 0, DynamicModel 0, nullInt 0, nullFloat 0, nullBool 0, Record 0, recordReads 0, arrayOf 0, nullString 0 |
| fts-records-prepared-2~prepare | worktree | 5 | 0.119 | 0.169 | 0.251 | - | - | - | - | - | nullFloat 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullInt 0, nullBool 0, Record 0, boundaryCalls 0, recordSets 0, recordReads 0, nullString 0 |
| fts-records-prepared-2~bind | 42683cc | 5 | 0.016 | 0.022 | 0.030 | - | - | - | - | - | arrayOf 0, Record 0, boundaryCalls 2, recordSets 0, recordReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, nullBool 0, fieldReads 0 |
| fts-records-prepared-2~bind | worktree | 5 | 0.016 | 0.021 | 0.020 | - | - | - | - | - | boundaryCalls 2, recordSets 0, nullInt 0, Record 0, recordReads 0, fieldReads 0, DynamicModel 0, arrayOf 0, nullString 0, nullFloat 0, nullBool 0 |

Unsupported: small fts-records-prepared-2~prepare vanilla-native; small fts-records-prepared-2~prepare vanilla-plain; small fts-records-prepared-2~bind vanilla-native; small fts-records-prepared-2~bind vanilla-plain; large fts-records-prepared-2~prepare vanilla-native; large fts-records-prepared-2~prepare vanilla-plain; large fts-records-prepared-2~bind vanilla-native; large fts-records-prepared-2~bind vanilla-plain.
Non-equivalent: none.
Within trial noise (the p50 change does not exceed the larger trial range of the two cells): small fts-records-prepared-2 vanilla-native against fts-records-2 vanilla-native; small fts-records-prepared-2 vanilla-plain against fts-records-2 vanilla-plain; small fts-records-prepare-each vanilla-native against fts-records-2 vanilla-native; small fts-records-prepare-each vanilla-plain against fts-records-2 vanilla-plain; large fts-records-prepared-2 42683cc against fts-records-2 42683cc; large fts-records-prepared-2 worktree against fts-records-2 worktree; large fts-records-prepared-2 vanilla-native against fts-records-2 vanilla-native; large fts-records-prepared-2 vanilla-plain against fts-records-2 vanilla-plain; large fts-records-prepare-each 42683cc against fts-records-2 42683cc; large fts-records-prepare-each vanilla-native against fts-records-2 vanilla-native; large fts-records-prepare-each vanilla-plain against fts-records-2 vanilla-plain.

---

Generated from `results/f006-record-sql.json` (created 2026-12-19T05:59:44.030Z, protocol 2): 5 paired trials, 200 batches
of about 10 ms and 200 individual executions per trial, clock reading 4 us. Times are ms per operation in the JSVM;
batch p50/p95 are medians over trials of the batch-mean percentiles, individual p95 the median of each trial's single-execution p95. Call counts
come from the separate deterministic check pass, not from the timed runs.

#### createRecordSql signature: an explicit $dbx against the $dbx the adapter reads itself

Variants: 42683cc, worktree, vanilla-native, vanilla-plain. Fixtures: record-sql-1, record-sql-1-global.

small scale:

| fixture | variant | trials | batch p50 | batch p95 | individual p95 | against | difference p50 | ratio p50 | ratio p95 | statements | calls |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| record-sql-1 | 42683cc | 5 | 0.190 | 0.263 | 0.275 | - | - | - | - | 1 | boundaryCalls 2, recordSets 0, recordReads 0, nullString 0, nullFloat 0, nullBool 0, Record 1, fieldReads 0, DynamicModel 0, arrayOf 1, nullInt 0 |
| record-sql-1 | worktree | 5 | 0.198 | 0.266 | 0.311 | - | - | - | - | 1 | Record 1, boundaryCalls 2, DynamicModel 0, nullString 0, nullFloat 0, nullBool 0, recordSets 0, recordReads 0, fieldReads 0, arrayOf 1, nullInt 0 |
| record-sql-1 | vanilla-native | 5 | 0.069 | 0.099 | 0.125 | - | - | - | - | 1 | boundaryCalls 2, DynamicModel 0, arrayOf 1, nullString 0, nullInt 0, nullFloat 0, nullBool 0, Record 1, recordSets 0, recordReads 0, fieldReads 0 |
| record-sql-1 | vanilla-plain | 5 | 0.059 | 0.098 | 0.128 | - | - | - | - | 1 | recordSets 0, fieldReads 0, nullString 0, nullInt 0, boundaryCalls 2, recordReads 0, DynamicModel 0, arrayOf 1, nullFloat 0, nullBool 0, Record 1 |
| record-sql-1-global | worktree | 5 | 0.194 | 0.268 | 0.276 | record-sql-1 worktree | -0.004 | 0.98x | 1.01x | 1 | recordSets 0, fieldReads 0, arrayOf 1, nullFloat 0, Record 1, recordReads 0, DynamicModel 0, nullString 0, nullInt 0, nullBool 0, boundaryCalls 1 |
| record-sql-1-global | vanilla-native | 5 | 0.057 | 0.094 | 0.120 | record-sql-1 vanilla-native | -0.013 | 0.82x | 0.95x | 1 | boundaryCalls 2, fieldReads 0, arrayOf 1, nullString 0, nullBool 0, recordSets 0, recordReads 0, DynamicModel 0, nullInt 0, nullFloat 0, Record 1 |
| record-sql-1-global | vanilla-plain | 5 | 0.062 | 0.096 | 0.127 | record-sql-1 vanilla-plain | 0.003 | 1.06x | 0.98x | 1 | arrayOf 1, nullString 0, nullInt 0, recordSets 0, fieldReads 0, nullFloat 0, nullBool 0, Record 1, boundaryCalls 2, recordReads 0, DynamicModel 0 |

large scale:

| fixture | variant | trials | batch p50 | batch p95 | individual p95 | against | difference p50 | ratio p50 | ratio p95 | statements | calls |
|---|---|---:|---:|---:|---:|---|---:|---:|---:|---:|---|
| record-sql-1 | 42683cc | 5 | 0.190 | 0.259 | 0.344 | - | - | - | - | 1 | nullBool 0, recordSets 0, arrayOf 1, nullInt 0, Record 1, boundaryCalls 2, recordReads 0, fieldReads 0, DynamicModel 0, nullString 0, nullFloat 0 |
| record-sql-1 | worktree | 5 | 0.206 | 0.276 | 0.303 | - | - | - | - | 1 | boundaryCalls 2, recordSets 0, arrayOf 1, nullString 0, nullFloat 0, recordReads 0, fieldReads 0, DynamicModel 0, nullInt 0, nullBool 0, Record 1 |
| record-sql-1 | vanilla-native | 5 | 0.063 | 0.097 | 0.133 | - | - | - | - | 1 | boundaryCalls 2, arrayOf 1, nullString 0, nullFloat 0, recordSets 0, recordReads 0, fieldReads 0, DynamicModel 0, nullInt 0, nullBool 0, Record 1 |
| record-sql-1 | vanilla-plain | 5 | 0.064 | 0.102 | 0.150 | - | - | - | - | 1 | DynamicModel 0, nullString 0, Record 1, recordSets 0, recordReads 0, fieldReads 0, arrayOf 1, nullInt 0, nullFloat 0, nullBool 0, boundaryCalls 2 |
| record-sql-1-global | worktree | 5 | 0.185 | 0.246 | 0.337 | record-sql-1 worktree | -0.021 | 0.90x | 0.89x | 1 | Record 1, recordSets 0, fieldReads 0, DynamicModel 0, nullString 0, nullInt 0, nullFloat 0, boundaryCalls 1, recordReads 0, arrayOf 1, nullBool 0 |
| record-sql-1-global | vanilla-native | 5 | 0.065 | 0.095 | 0.107 | record-sql-1 vanilla-native | 0.002 | 1.03x | 0.98x | 1 | fieldReads 0, arrayOf 1, nullString 0, nullInt 0, nullBool 0, Record 1, boundaryCalls 2, recordSets 0, DynamicModel 0, nullFloat 0, recordReads 0 |
| record-sql-1-global | vanilla-plain | 5 | 0.058 | 0.097 | 0.159 | record-sql-1 vanilla-plain | -0.006 | 0.91x | 0.95x | 1 | boundaryCalls 2, recordSets 0, fieldReads 0, DynamicModel 0, arrayOf 1, nullString 0, nullInt 0, nullFloat 0, recordReads 0, nullBool 0, Record 1 |

Unsupported: small record-sql-1-global 42683cc; large record-sql-1-global 42683cc.
Non-equivalent: none.
Within trial noise (the p50 change does not exceed the larger trial range of the two cells): small record-sql-1-global worktree against record-sql-1 worktree; small record-sql-1-global vanilla-native against record-sql-1 vanilla-native; small record-sql-1-global vanilla-plain against record-sql-1 vanilla-plain; large record-sql-1-global worktree against record-sql-1 worktree; large record-sql-1-global vanilla-native against record-sql-1 vanilla-native; large record-sql-1-global vanilla-plain against record-sql-1 vanilla-plain.

<!-- feature-006-report:end -->

## data-api-reviewed (PocketBase data API work, after pb-query 0.6.0)

The reviewed source of the data API work against 0.6.0, and the first times of the calls that 0.6.0 does not have.

- Command: `npm run perf -- --name data-api-reviewed --variants baseline=git:be0611d,again=git:be0611d,worktree,vanilla-native,vanilla-plain
  --fixtures <97 ids> --sample-ms 5 --max-load 5 --cold-fixtures pk`, then `npm run sdk-cost -w tests/perf -- --name data-api-reviewed`. Both
  scales, 5 paired trials of 200 samples and 200 individual executions, timing protocol 2, created 2026-12-20T16:24Z.
- `baseline` and `again` are the same source, the release commit of 0.6.0. The largest difference of one of their trials is the noise of a
  fixture; a change counts only beyond it.
- Fixtures: the Record, per-request context and porting fixtures, `schema-declare`, `adapter-records`, every `data-*` fixture and the SQL controls
  `pk`, `views-20`, `rows-100-wide`, `in-100`, `bulk-insert-bind` and `json-rows-insert-7`.
- One-minute load average 1.6 to 3.4, limit 5. Discarded trials: none.
- The raw files (12 MB and 0.7 MB) are not in the repository, so the spec does not check the tables below; the commands above reproduce them.
- Memory was not measured.

### Against 0.6.0

58 fixtures at two scales give 116 comparisons of p50: 32 slower, 9 faster, 75 within the noise. No SQL control is slower.

| fixture (small / large) | 0.6.0 p50 ms | p50 ms | change | noise |
|---|---:|---:|---:|---:|
| `record-save` | 0.049 / 0.050 | 0.051 / 0.052 | +3.5 % / +2.7 % (noise) | 1.1 % / 5.2 % |
| `record-save-native` | 0.034 / 0.035 | 0.035 / 0.036 | +5.1 % / +3.5 % (noise) | 5.0 % / 7.3 % |
| `record-save-none` | 0.034 / 0.035 | 0.035 / 0.036 | +2.9 % (noise) / +6.9 % (noise) | 9.7 % / 7.4 % |
| `record-save-wide` | 0.156 / 0.159 | 0.162 / 0.164 | +4.0 % / +3.1 % | 1.1 % / 1.6 % |
| `record-save-wide-none` | 0.099 / 0.094 | 0.098 / 0.099 | -1.3 % (noise) / +5.4 % (noise) | 9.4 % / 12.9 % |
| `record-update-native` | 0.057 / 0.057 | 0.057 / 0.058 | +0.1 % (noise) / +0.2 % (noise) | 2.0 % / 15.1 % |
| `record-update-wide-none` | 0.125 / 0.127 | 0.129 / 0.133 | +3.3 % / +4.0 % | 0.5 % / 0.6 % |
| `record-create-native` | 0.041 / 0.040 | 0.041 / 0.039 | -0.5 % (noise) / -1.1 % (noise) | 7.3 % / 1.7 % |
| `record-find-1` | 0.066 / 0.066 | 0.067 / 0.067 | +1.8 % / +1.9 % | 1.7 % / 0.2 % |
| `context-tx-per-call` | 0.275 / 0.277 | 0.277 / 0.281 | +0.8 % / +1.2 % (noise) | 0.4 % / 1.3 % |
| `record-find-100` | 0.774 / 0.777 | 0.751 / 0.752 | -2.7 % / -3.3 % | 0.9 % / 1.1 % |
| `record-find-100-select` | 0.804 / 0.793 | 0.774 / 0.772 | -3.5 % / -3.2 % (noise) | 2.5 % / 5.2 % |
| `record-tx-wide-none` | 0.142 / 0.140 | 0.145 / 0.146 | +2.5 % (noise) / +3.4 % | 13.8 % / 1.1 % |
| `schema-declare` | 0.199 / 0.201 | 0.177 / 0.176 | -11.0 % / -11.6 % | 2.2 % / 3.9 % |
| `adapter-records` | 0.003 / 0.003 | 0.002 / 0.002 | -10.9 % / -13.6 % | 0.8 % / 1.0 % |

- What is slower costs at most 6.0 us per operation and at most 5.1 %. "(noise)" marks a change within the noise of its fixture.
- **Saving a loaded Record** takes 1.5 to 6.0 us longer (3.1 to 5.1 %) in the fixtures where the change exceeds the noise. Before a save became a
  plain `app.save`, an earlier run of this work had measured 4 to 5 us (8 to 16 %) for a Record of the narrow schema.
- No fixture misses a budget that it met in 0.6.0. `record-find-100`, `record-find-100-wide`, `views-20` and `in-100` miss the p50 budget as they did
  in 0.6.0, `record-find-100-wide` the p95 budget too.
- The other SQL fixtures were timed on 2026-12-20, before the last changes to the Record adapter and the field declarations. No
  slowdown beyond the noise was larger than 1 % there, and the SQL builders and their compiler did not change afterwards.

### Calls added after 0.6.0

Overhead over `vanilla-plain`, the same native calls by hand. Every fixture meets both budgets: the p50 overhead is at most 0.163 ms
(limit 0.200 ms or 10 %), the p95 overhead at most 0.219 ms (limit 0.500 ms or 10 %).

| fixture (small / large) | p50 ms | `vanilla-plain` p50 ms | overhead p50 ms | overhead p95 ms |
|---|---:|---:|---:|---:|
| `data-find-id` | 0.036 / 0.036 | 0.028 / 0.028 | 0.008 / 0.008 | 0.011 / 0.011 |
| `data-find-id-filter` | 0.067 / 0.067 | 0.040 / 0.040 | 0.027 / 0.026 | 0.037 / 0.039 |
| `data-find-ids-20` | 0.162 / 0.165 | 0.153 / 0.156 | 0.009 / 0.009 | 0.013 / 0.008 |
| `data-find-ids-filter` | 0.139 / 0.143 | 0.117 / 0.120 | 0.022 / 0.022 | 0.035 / 0.035 |
| `data-find-all` | 0.089 / 0.091 | 0.067 / 0.069 | 0.022 / 0.022 | 0.028 / 0.029 |
| `data-find-by-data` | 0.037 / 0.038 | 0.028 / 0.028 | 0.009 / 0.010 | 0.012 / 0.013 |
| `data-find-first-filter` | 0.075 / 0.075 | 0.034 / 0.035 | 0.041 / 0.040 | 0.056 / 0.054 |
| `data-find-filter` | 0.165 / 0.164 | 0.131 / 0.131 | 0.034 / 0.034 | 0.047 / 0.046 |
| `data-find-partial` | 0.043 / 0.043 | 0.022 / 0.023 | 0.021 / 0.021 | 0.029 / 0.026 |
| `data-find-partial-20` | 0.178 / 0.180 | 0.132 / 0.135 | 0.046 / 0.045 | 0.057 / 0.056 |
| `data-count` | 0.030 / 0.030 | 0.012 / 0.013 | 0.018 / 0.018 | 0.024 / 0.023 |
| `data-find-view-file` | 0.086 / 0.086 | 0.077 / 0.077 | 0.009 / 0.009 | 0.012 / 0.013 |
| `data-find-email` | 0.030 / 0.030 | 0.022 / 0.022 | 0.008 / 0.008 | 0.011 / 0.011 |
| `data-find-token` | 0.031 / 0.031 | 0.021 / 0.021 | 0.010 / 0.010 | 0.014 / 0.014 |
| `data-expand-1` | 0.149 / 0.155 | 0.095 / 0.098 | 0.054 / 0.057 | 0.078 / 0.115 |
| `data-expand-20` | 0.686 / 0.719 | 0.619 / 0.656 | 0.067 / 0.064 | 0.080 / 0.108 |
| `data-query-expand` | 0.436 / 0.394 | 0.273 / 0.231 | 0.163 / 0.163 | 0.199 / 0.219 |
| `data-dynamic-select` | 0.225 / 0.227 | 0.157 / 0.158 | 0.068 / 0.069 | 0.091 / 0.090 |
| `data-collection-get` | 0.408 / 0.401 | 0.366 / 0.370 | 0.043 / 0.031 | 0.041 / 0.064 |
| `data-collection-rules` | 0.059 / 0.059 | 0.035 / 0.035 | 0.024 / 0.023 | 0.032 / 0.031 |
| `data-access-rule` | 0.135 / 0.134 | 0.060 / 0.061 | 0.074 / 0.073 | 0.104 / 0.105 |
| `data-filter-grammar` | 0.548 / 0.645 | 0.413 / 0.511 | 0.134 / 0.134 | 0.189 / 0.185 |
| `data-filter-operands` | 0.334 / 2.141 | 0.212 / 2.012 | 0.122 / 0.129 | 0.170 / 0.173 |
| `data-fields` | 0.059 / 0.059 | 0.036 / 0.037 | 0.023 / 0.022 | 0.031 / 0.030 |
| `data-build-save` | 0.125 / 0.126 | 0.094 / 0.095 | 0.030 / 0.031 | 0.046 / 0.064 |
| `data-load-save` | 0.135 / 0.139 | 0.093 / 0.096 | 0.042 / 0.043 | 0.065 / 0.081 |
| `data-modifiers` | 0.115 / 0.122 | 0.107 / 0.115 | 0.007 / 0.008 | 0.006 / 0.054 |
| `data-delete-id` | 0.054 / 0.085 | 0.050 / 0.082 | 0.004 / 0.003 | 0.005 / 0.005 |
| `data-delete-record` | 0.038 / 0.038 | 0.032 / 0.033 | 0.006 / 0.005 | 0.008 / 0.009 |
| `data-unsafe-save` | 0.070 / 0.064 | 0.060 / 0.054 | 0.010 / 0.010 | 0.015 / 0.019 |
| `data-unsafe-read` | 0.055 / 0.055 | 0.031 / 0.032 | 0.024 / 0.024 | 0.031 / 0.031 |
| `data-truncate` | 0.055 / 0.051 | 0.044 / 0.042 | 0.011 / 0.010 | 0.013 / 0.013 |
| `data-auth-linked-record` | 0.106 / 0.106 | 0.084 / 0.084 | 0.023 / 0.023 | 0.027 / 0.028 |
| `data-auth-linked-collection` | 0.094 / 0.094 | 0.082 / 0.082 | 0.012 / 0.012 | 0.015 / 0.018 |
| `data-auth-linked-one` | 0.117 / 0.117 | 0.086 / 0.086 | 0.031 / 0.031 | 0.042 / 0.042 |
| `data-auth-linked-delete` | 0.422 / 0.424 | 0.402 / 0.403 | 0.020 / 0.022 | 0.036 / 0.033 |

Compiling alone: `data-filter-grammar~compile` 0.119 / 0.120 ms, `data-filter-operands~compile` 0.112 / 0.112 ms, `data-access-rule~compile` 0.044 / 0.044 ms.

### SDK adapters

Microseconds per call in Node on a stub client, without network, server or the SDK itself.

| case | pb-query p50 | by hand p50 | overhead p50 | overhead p95 |
|---|---:|---:|---:|---:|
| `records-fetch-page` | 1.54 | 0.17 | 1.36 | 1.38 |
| `records-fetch-first` | 0.76 | 0.14 | 0.62 | 0.65 |
| `records-fetch-all-expand` | 1.17 | 0.02 | 1.15 | 1.18 |
| `records-get-one` | 0.60 | 0.02 | 0.58 | 0.59 |
| `records-create` | 0.11 | 0.02 | 0.09 | 0.09 |
| `records-update` | 0.12 | 0.02 | 0.10 | 0.11 |
| `records-delete` | 0.07 | 0.04 | 0.03 | 0.03 |
| `auth-with-password` | 0.02 | 0.02 | 0.00 | 0.00 |
| `auth-refresh` | 0.02 | 0.02 | 0.00 | 0.00 |
| `auth-request-password-reset` | 0.02 | 0.02 | 0.00 | 0.00 |
| `batch-each-method` | 1.59 | 0.02 | 1.57 | 2.04 |
| `batch-create-20` | 3.60 | 0.04 | 3.57 | 3.71 |
| `files-url` | 0.02 | 0.01 | 0.00 | 0.00 |
| `files-token` | 0.03 | 0.02 | 0.01 | 0.01 |
| `realtime-subscribe` | 1.13 | 0.08 | 1.05 | 1.14 |
| `realtime-unsubscribe` | 0.02 | 0.02 | 0.00 | 0.00 |
| `collections-get` | 0.21 | 0.14 | 0.08 | 0.08 |
| `collections-rules` | 0.12 | 0.05 | 0.07 | 0.07 |
| `collections-fetch-page` | 0.30 | 0.16 | 0.13 | 0.14 |
