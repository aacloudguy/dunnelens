# -*- mode: python ; coding: utf-8 -*-
import os
import sys
from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_dynamic_libs, collect_submodules, copy_metadata

block_cipher = None

# Base directory for sidecar python
sidecar_dir = os.path.abspath(os.path.dirname(SPEC))

# Data files
datas = [
    (os.path.join(sidecar_dir, 'common.py'), '.'),
    (os.path.join(sidecar_dir, 'lifecycle.py'), '.'),
    (os.path.join(sidecar_dir, 'security'), 'security'),
    (os.path.join(sidecar_dir, 'models', 'checksums.json'), 'models'),
    # Model manifest with per-file SHA-256 pins; security/integrity.py looks for
    # <sidecar>/models/models.json in the frozen bundle and refuses unpinned files.
    (os.path.join(sidecar_dir, '..', '..', 'backend', 'config', 'models.json'), 'models'),
    # SHA-256 pins for the ONNX OCR models shipped inside rapidocr_onnxruntime.
    (os.path.join(sidecar_dir, 'ocr', 'pinned_models.json'), 'ocr'),
]

# Explicitly ensure transformers models are bundled (avoids ModuleNotFoundError for dynamic tokenizer auto-discovery)
try:
    import transformers
    t_dir = os.path.dirname(transformers.__file__)
    datas.append((os.path.join(t_dir, 'models'), 'transformers/models'))
except Exception as e:
    print(f"[sidecar.spec] Warning: direct transformers models collection failed: {e}")

# CUDA DLL exclusions disabled: bundle all CUDA/cuDNN DLLs required at runtime
EXCLUDED_DLLS = set()

def should_exclude_binary_file(src, dst=''):
    for p in (src, dst):
        if not p:
            continue
        base = os.path.basename(str(p)).lower()
        if base in EXCLUDED_DLLS:
            return True
    return False

# Helper to filter out C/C++ header files (prevents Windows MAX_PATH errors in NSIS)
def should_exclude_data_file(src, dst=''):
    if should_exclude_binary_file(src, dst):
        return True
    src_clean = str(src).replace('\\', '/').lower()
    dst_clean = str(dst).replace('\\', '/').lower()
    # Keep thinc CUDA kernel files (.cu) required by thinc backends
    if ('thinc' in src_clean or 'thinc' in dst_clean) and (src_clean.endswith('.cu') or dst_clean.endswith('.cu')):
        return False
    if src_clean.endswith(('.h', '.hpp', '.cuh', '.c', '.cpp', '.cu')):
        return True
    return False

# Collect data files from installed packages
for pkg in ['pysbd', 'kokoro', 'misaki', 'transformers', 'thinc', 'language_tags', 'espeakng_loader', 'spacy']:
    try:
        pkg_datas = collect_data_files(pkg)
        for item in pkg_datas:
            if isinstance(item, (list, tuple)) and len(item) >= 2:
                if not should_exclude_data_file(item[0], item[1]):
                    datas.append(item)
            elif isinstance(item, str):
                if not should_exclude_data_file(item):
                    datas.append(item)
    except Exception as e:
        print(f"[sidecar.spec] Warning: collect_data_files failed for {pkg}: {e}")

datas = [
    d for d in datas
    if not should_exclude_data_file(d[0], d[1] if isinstance(d, (list, tuple)) and len(d) > 1 else '')
]

# Collect package dist-info metadata (required for packages using importlib.metadata.version)
for pkg in ['imageio', 'tqdm', 'regex', 'requests', 'packaging', 'transformers', 'torch', 'rapidocr_onnxruntime', 'onnxruntime', 'kokoro', 'misaki', 'tokenizers', 'safetensors', 'filelock', 'numpy', 'pydantic', 'fastapi', 'thinc', 'language_tags', 'espeakng_loader', 'spacy', 'en_core_web_sm']:
    try:
        datas += copy_metadata(pkg)
    except Exception as e:
        print(f"[sidecar.spec] Warning: copy_metadata failed for {pkg}: {e}")

# Collect dynamic libraries (DLLs)
binaries = []
for pkg in ['onnxruntime', 'espeakng_loader']:
    try:
        binaries += collect_dynamic_libs(pkg)
    except Exception as e:
        print(f"[sidecar.spec] Warning: collect_dynamic_libs failed for {pkg}: {e}")

binaries = [
    b for b in binaries
    if not should_exclude_binary_file(b[0], b[1] if len(b) > 1 else '')
]

# Explicit hidden imports
hiddenimports = [
    # Uvicorn ASGI internals
    'uvicorn.logging',
    'uvicorn.loops',
    'uvicorn.loops.auto',
    'uvicorn.protocols',
    'uvicorn.protocols.http',
    'uvicorn.protocols.http.auto',
    'uvicorn.protocols.websockets',
    'uvicorn.protocols.websockets.auto',
    'uvicorn.lifespan',
    'uvicorn.lifespan.on',

    # Frameworks & Validation
    'fastapi',
    'starlette',
    'pydantic',
    'pydantic_core',
    'multipart',
    'unittest',

    # PyTorch & Neural Models
    'torch',
    'torchvision',
    'torch.utils',
    'torch.distributions',
    'transformers',
    'transformers.models.xlm_roberta',
    'transformers.models.auto',
    'transformers.models.metaclip_2',
    'tokenizers',
    'safetensors',

    # Document Parsers & NLP
    'pymupdf',
    'fitz',
    'docx',
    'striprtf',
    'pysbd',
    'thinc',

    # Text-to-Speech (Kokoro & Phonemizers)
    'kokoro',
    'soundfile',
    'misaki',
    'spacy',
    'en_core_web_sm',
    'espeakng_loader',
    'language_tags',

    # OCR (RapidOCR on ONNX Runtime) & Computer Vision
    'rapidocr_onnxruntime',
    'onnxruntime',
    'cv2',
    'PIL',

    # Sidecar internal modules
    'common',
    'lifecycle',
    'textmodels',
    'model_memory',
    'security.integrity',
    'ocr.routes',
    'ocr.engine',
    'ocr.vision_backend',
    'nlp.routes',
    'nlp.sanitize',
    'embed.routes',
    'parse.routes',
    'parse.structure',
    'pdfmath_sidecar.extract',
    'export_pdf.routes',
    'export_pdf.render',
    'tts.routes',
    'tts.synthesize',

    # ONNX Runtime engine (common.engine(); Intel Macs, requirements/intel-mac.txt).
    # Imported inside functions; torch/kokoro/rapidocr above are absent there and
    # PyInstaller only warns about them.
    'onnxmodels',
    'tts.kokoro_onnx',
    'tts.espeak_path',
    'misaki.en',
    'misaki.espeak',
    'phonemizer',
]

# Collect submodules for core dynamic packages
for pkg in ['pydantic', 'pydantic_core', 'uvicorn', 'fastapi', 'transformers.models.auto', 'transformers.models.xlm_roberta', 'transformers.models.metaclip_2', 'thinc', 'language_tags', 'spacy']:
    try:
        hiddenimports += collect_submodules(pkg)
    except Exception as e:
        print(f"[sidecar.spec] Warning: collect_submodules failed for {pkg}: {e}")

# RapidOCR: package code, its config.yaml and the bundled PP-OCRv4 ONNX models
try:
    r_datas, r_binaries, r_hidden = collect_all('rapidocr_onnxruntime')
    datas += r_datas
    binaries += r_binaries
    hiddenimports += r_hidden
except Exception as e:
    print(f"[sidecar.spec] Warning: collect_all failed for rapidocr_onnxruntime: {e}")

# Bundle en_core_web_sm spaCy model assets, binaries, and hiddenimports for Kokoro/misaki
try:
    en_datas, en_binaries, en_hidden = collect_all('en_core_web_sm')
    datas += en_datas
    binaries += en_binaries
    hiddenimports += en_hidden
except Exception as e:
    print(f"[sidecar.spec] Warning: collect_all failed for en_core_web_sm: {e}")

# macOS: Apple Vision OCR backend (pyobjc bridges; the recogniser ships with the OS)
if sys.platform == 'darwin':
    hiddenimports += ['objc', 'Foundation', 'Quartz', 'Vision']
    for pkg in ['pyobjc-core', 'pyobjc-framework-Quartz', 'pyobjc-framework-Vision']:
        try:
            datas += copy_metadata(pkg)
        except Exception as e:
            print(f"[sidecar.spec] Warning: copy_metadata failed for {pkg}: {e}")

# Vendored pdfmath (/v1/math). Imported lazily inside a function, so PyInstaller
# cannot see it; dev-tool subpackages (network/subprocess tooling) stay out.
_PDFMATH_DEV = ('pdfmath.corpus', 'pdfmath.eval', 'pdfmath.speech', 'pdfmath.cli', 'pdfmath.debug')
hiddenimports += collect_submodules('pdfmath', filter=lambda name: not name.startswith(_PDFMATH_DEV))
hiddenimports += collect_submodules('pdfminer')
try:
    datas += copy_metadata('pdfminer.six')
except Exception as e:
    print(f"[sidecar.spec] Warning: copy_metadata failed for pdfminer.six: {e}")
datas.append((os.path.join(sidecar_dir, 'pdfmath', 'LICENSE'), 'pdfmath'))
datas.append((os.path.join(sidecar_dir, 'pdfmath', 'NOTICE'), 'pdfmath'))

hiddenimports = list(set(hiddenimports))

# ── Bulletproof PyTorch & CUDA Bundling ──
try:
    # 1. Collect everything from torch (datas, binaries, hiddenimports)
    torch_datas, torch_binaries, torch_hiddenimports = collect_all('torch')
    datas += torch_datas
    binaries += torch_binaries
    hiddenimports += torch_hiddenimports
    
    # 2. CUDA builds only (Windows/Linux): the NVIDIA runtime wheels pip installs
    #    alongside torch. macOS torch uses Metal and has no nvidia package.
    if sys.platform in ('win32', 'linux'):
        import glob
        try:
            import nvidia
        except ImportError:
            nvidia = None  # CPU-only torch build
        if nvidia is not None:
            nvidia_path = os.path.dirname(nvidia.__file__)
            pattern = '*.dll' if sys.platform == 'win32' else '*.so*'
            for lib in glob.glob(os.path.join(nvidia_path, '**', pattern), recursive=True):
                # Place these in the root _internal folder so PyTorch can find them
                binaries.append((lib, '.'))
except Exception as e:
    print(f"[sidecar.spec] Warning: bulletproof torch/nvidia bundling failed: {e}")

a = Analysis(
    [os.path.join(sidecar_dir, 'main.py')],
    pathex=[sidecar_dir],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        'tkinter',
        'matplotlib.tests',
        # Not used since textmodels.py replaced sentence-transformers (2026-11-30);
        # excluded so a dev venv that still has them doesn't bundle them.
        'sentence_transformers',
        'sklearn',
        'scipy',
        'numpy.tests',
        'IPython',
        'jupyter',
        'pytest',
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='dunnelens-sidecar',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    # macOS: sign with the Developer ID from the environment (unset = ad-hoc/unsigned
    # dev build) and the same hardened-runtime entitlements as the app.
    codesign_identity=(os.environ.get('APPLE_SIGNING_IDENTITY') or None) if sys.platform == 'darwin' else None,
    entitlements_file=(os.path.join(sidecar_dir, '..', '..', 'src-tauri', 'entitlements.plist')
                       if sys.platform == 'darwin' else None),
)

# Post-analysis filter: strip any C++ headers and excluded CUDA DLLs
a.datas = [
    d for d in a.datas
    if not should_exclude_data_file(d[1], d[0])
    and not should_exclude_binary_file(d[0], d[1] if len(d) > 1 else '')
]

# Post-analysis filter: strip heavy unused CUDA DLLs (cufft, cusparse, cudnn_engines_precompiled)
a.binaries = [
    b for b in a.binaries
    if not should_exclude_binary_file(b[0], b[1] if len(b) > 1 else '')
]

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='dunnelens-sidecar',
)

