# Test fixtures

`seed/` is a frozen copy of a store seed (brand row, three products, currencies) that core tests run against, so core tests never read `site/`.
It is test data, not the live seed: edit it only when a core test needs different data. The live store seed is `site/seed/`.
