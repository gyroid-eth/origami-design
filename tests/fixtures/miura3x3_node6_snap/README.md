# miura3x3_node6_snap — analyzer acceptance fixture

Plain 3x3 Miura (rows=3,cols=3,angle=60), node6 snap. Reaction coordinate: `node:6:z`.

- **state_a** = snapped self-holding basin (node6 z=+1.53, E=1.91, crease residual 66deg).
- **state_b** = flat/deployed basin (node6 z=-0.04, E=0).

Both are FREE-relaxed (anchors=[]): Shuto made state_a by constrain->snap->release->relax->save,
so it is a genuine self-holding basin (proves bistability). Lighter than mini_miura_ab_hard_rest055
(E~2 vs ~200: default stiffness, not axial=1000). Representative real snap case for the A/B analyzer.

Analyzer acceptance role:

- tier2/nightly only (`ORIGAMI_RUN_SLOW=1`), not default pytest.
- anchor-free projection regression: `barrier(projection)` must match `barrier(3-2-1)` while both endpoints remain free equilibria modulo gauge.
- transition states must come from saddle IRC descent, not constrained pulled sweep rows.
- reaction invariant: `node:6:z` and full A-to-B `chord` arclength must return the same saddle energy.
- loader guard: state exports with mismatched `current_state.hinges[*].rest_angle_deg` must hard-fail instead of silently mixing fold schedules.

Source exports kept alongside: parametric_miura_live_2026-07-08T09-36-*.json
