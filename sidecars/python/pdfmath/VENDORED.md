# Vendored: pdfmath 0.1.0

This is an unmodified copy of the `pdfmath` package, a decompiler for TeX mathematics. It turns a born-digital PDF into a layout tree and then into MathML or LaTeX. The sidecar's `/v1/math` route uses it (`pdfmath_sidecar/extract.py`).

- **Upstream:** https://github.com/adamdeprince/pdfmath (PyPI `pdfmath`)
- **Version:** 0.1.0
- **Source:** `pdfmath-0.1.0.tar.gz` from PyPI, sha256 `9e0e5397ad6302c460b3f1a4835777d17fb9871d7861bdf505d00c8794308c72`. The hash was checked against PyPI's published digest.
- **License:** MIT, in `LICENSE` in this directory, which must stay with the copy. `NOTICE` holds the upstream data attributions.
- **Runtime dependency:** `pdfminer.six`, pinned in `requirements/base.txt`.

Only the `pdfmath/` package directory was copied. The upstream `tests/`, `tools/` and packaging files were left out, and no file was edited.

The sidecar uses only `extraction`, `detection`, `parse`, `latex` and `fonts.mathparams`, plus whatever those import. The following subpackages are dev tooling. They can run external programs or fetch from the network, and nothing in the sidecar imports them:
- `corpus` (arXiv download, LaTeX compile)
- `eval` (LaTeXML)
- `speech` (Node speech-rule-engine)

`tests/test_pdfmath_vendored.py` checks that boundary.

**To update:** download the new sdist, check its sha256 against PyPI, replace this directory wholesale, and update the version and hash here.
