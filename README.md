# Brewed to Perfection: A Sleepy Owl Barista's First Latte Art

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-ff6b35)](https://make.fun/bounty/u-anhtan7d123-brewed-to-perfection-a-sleepy-owl-ce6116db)
[![GitHub repo](https://img.shields.io/badge/GitHub-makefun--brewed--owl-181717?logo=github)](https://github.com/xiaoxiao87ns/makefun-brewed-owl)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A tiny sleepy owl barista, apron on and one eye half closed, concentrates
very hard on pouring steamed milk into a big coral cup — and produces a
hilariously crooked heart: one fat lobe, one skinny drooping lobe, and a
tip kicked sideways. The chalkboard says it all: FIRST DAY!

![The sleepy owl barista pouring a crooked latte-art heart](screenshots/entry.png)

## How it works

The whole illustration is procedural. `main.ts` contains a small SDF
(signed distance field) rasterizer written from scratch — ellipses,
rounded rectangles, scanline polygons, tapered capsule strokes, gradients,
soft glows, a tiny stroke font for the lettering, and a hand-rolled PNG
encoder (CRC32 + zlib deflate). The scene is rendered at 2x and
box-downsampled for anti-aliasing. No network, no third-party dependencies,
Node standard library only.

## Run it

```sh
node main.ts
```

This writes a 1024x1024 PNG to `output/entry.png`, or to
`$MAKEFUN_OUTPUT_DIR/entry.png` when that environment variable is set.

## License

MIT — see [LICENSE](LICENSE).
