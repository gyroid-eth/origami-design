# Third-Party Notices

`origami-design` is licensed under the MIT License (see [LICENSE](./LICENSE)).
It includes or links against the following third-party open-source components:

## Vendored Components

### Origami Simulator (`webdemo/os_oracle/`)
- **Authors**: Amanda Ghassaei, Erik Demaine, Neil Gershenfeld, and contributors
- **Repository**: https://github.com/amandaghassaei/OrigamiSimulator
- **License**: MIT License (full license text in `webdemo/os_oracle/LICENSE`, local modification notes in `webdemo/os_oracle/NOTICE`)

### html-to-image (`webdemo/vendor/html-to-image.js`)
- **Version**: 1.11.13
- **Repository**: https://github.com/bubkoo/html-to-image
- **License**: MIT License

### html2canvas (`webdemo/vendor/html2canvas.min.js`)
- **Version**: 1.4.1
- **Repository**: https://github.com/niklasvh/html2canvas
- **License**: MIT License

## External CDN / Runtime Dependencies

### Three.js
- **Version**: 0.160.0 (loaded via jsDelivr importmap in `webdemo/playground.html`)
- **Repository**: https://github.com/mrdoob/three.js
- **License**: MIT License

## Scientific References

The bar-and-hinge physics solver, arc-length path continuation, and chain-of-states transition-state analyzer in this repository implement standard methods from the literature:

- Liu, K. & Paulino, G.H. (2017). *Nonlinear mechanics of non-rigid origami: an efficient computational approach.* Proc. R. Soc. A, 473(2206).
- Yang, Y.B. & Shieh, M.S. (1990). *Solution method for nonlinear problems with multiple critical points.* AIAA Journal, 28(12).
- Henkelman, G., Uberuaga, B.P. & Jónsson, H. (2000). *A climbing image nudged elastic band method for finding saddle points and minimum energy paths.* J. Chem. Phys., 113(22).
- E, W., Ren, W. & Vanden-Eijnden, E. (2002). *String method for the study of rare events.* Phys. Rev. B, 66(5).
- Ghassaei, A., Demaine, E.D. & Gershenfeld, N. (2018). *Fast, interactive origami simulation using GPU computation.* Origami⁷.
