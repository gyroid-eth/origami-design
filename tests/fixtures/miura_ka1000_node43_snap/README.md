# miura_ka1000_node43_snap — large-barrier analyzer fixture

273-node Miura, ka=1000, fold_progress=0.52, node43 snap. Reaction: `node:43:z`.

- state_a = snapped basin (E=241.85804540901015).
- state_b = deployed basin (E=116.48285198746972).

Large-barrier case (E~200s vs miura3x3's ~2): the arclength path descends toward B but is
truncated at max_icr=60 (peak ~642 rel, B at ~-125 rel). Reproduces the descent-continuation
truncation. Captured from Shuto's live tab 2026-07-08.
