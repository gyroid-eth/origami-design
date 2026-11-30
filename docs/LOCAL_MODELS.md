# Local & Private Model Overlays

The public repository ships with a lightweight, permissively licensed curated gallery in `webdemo/data/os_model_manifest.json`.

If you want to keep **private research patterns, collaborator CAD/DXF files, or a local OrigamiSimulator asset library** visible in your local Playground without ever committing them to git, use the built-in local overlay mechanism.

## 1. Local Overlay File (`webdemo/data/local_models.json`)

At runtime, the Model Library loads `./data/os_model_manifest.json` and then optionally fetches `./data/local_models.json` (a missing `404` is ignored cleanly).

`webdemo/data/local_models.json` is listed in `.gitignore`, so it stays strictly local.

Example `webdemo/data/local_models.json`:

```json
{
  "models": [
    {
      "name": "my_private_pattern",
      "category": "Local",
      "source": "DXF",
      "vert_count": 58,
      "status": "ready",
      "heavy": false,
      "prebaked": true,
      "baked_file": "_local_my_private_pattern.json",
      "reason": "Private prototype (not committed to git)"
    }
  ]
}
```

Place converted JSON files prefixed with `_local_` inside `webdemo/data/converted/` (also git-ignored).

## 2. Converting Your Own `.fold` / `.svg` / `.dxf` / Image Files

With the local dev server (`npm start`) and Python dependencies installed, drag and drop `.fold`, `.svg`, `.dxf`, or crease-pattern images directly onto the 3D viewport — `webdemo/serve.mjs` converts them on the fly via `POST /convert`.

Or convert from the command line:

```bash
python3 scripts/fold_to_playground.py input.fold webdemo/data/converted/_local_input.json
python3 scripts/svg_to_playground.py  input.svg  webdemo/data/converted/_local_input.json
python3 scripts/dxf_to_playground.py  input.dxf  webdemo/data/converted/_local_input.json
```

## 3. Importing Models from a Local OrigamiSimulator Clone

If you have a local clone of [OrigamiSimulator](https://github.com/amandaghassaei/OrigamiSimulator) (e.g., `~/code/origami-refs/OrigamiSimulator`), you can convert its examples locally with `scripts/build_os_manifest.py` for your own workspace. Do not commit third-party copyrighted crease patterns back to the public repository without verifying each designer's redistribution terms.
