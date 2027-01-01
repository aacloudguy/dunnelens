#!/usr/bin/env node
/**
 * scripts/run-all-tests.js
 *
 * Runs all regression suites in order.
 * Stops immediately on the first failure and exits with code 1.
 * Exits code 0 with "ALL <n> SUITES PASS" if all pass.
 *
 * Automatically verifies and starts local Python sidecar if offline,
 * ensuring seamless execution across developer environments.
 *
 * --fast (npm run test:fast): the everyday loop. No sidecar, no network:
 * skips MODEL_SUITES and NETWORK_SUITES and points the sidecar URL at a
 * closed port, so nothing waits on a model. Run the full `npm test` before
 * committing.
 */

'use strict';

const { spawnSync, spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');

// Isolate test DB from dev DB so test runs do not wipe user Library
process.env.DB_PATH = path.join(ROOT, 'storage', 'test-data.db');

// Start every run from an empty test DB, so rows and schema changes left by
// earlier runs (or by one suite for the next) can't make a suite pass or fail.
for (const suffix of ['', '-wal', '-shm']) {
  fs.rmSync(process.env.DB_PATH + suffix, { force: true });
}

// Give suites their own storage dir (covers, staging, TTS cache, settings.json)
// instead of the repo's storage/, which also holds the dev DB and the
// developer's settings. Removed when the run ends.
const TEST_STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dunnelens-test-storage-'));
process.env.STORAGE_DIR = TEST_STORAGE_DIR;
// The run itself is what holds a claim (dunneturnstile run); a server it starts must not ask for another.
process.env.DUNNELENS_TURNSTILE = 'off';
process.on('exit', () => {
  try { fs.rmSync(TEST_STORAGE_DIR, { recursive: true, force: true }); } catch (_) {}
});

const TIMEOUT_MS = 600_000;

const SUITES = [
  'epub_text_kept_test.js',
  'epub_title_test.js',
  'f_version_sync_test.js',
  'phase5_1_bundle_export_test.js',
  'dunnenote_export_test.js',
  'lens_export_test.js',
  'lens_export_pdf_test.js',
  'f_nested_emphasis_test.js',
  'f_model_folder_test.js',
  'phase5_7_3_parse_test.js',
  'build3b_test.js',
  'build3b_finalization_test.js',
  'build3b_hardening_test.js',
  'build3b16_structure_test.js',
  'build3b17_real_pdf_test.js',
  'build3b19_pdfjs_parser_test.js',
  'build4_1_editorial_intelligence_test.js',
  'build4_2a_planner_test.js',
  'build4_2bc_single_book_test.js',
  'build4_editorial_synthesis_test.js',
  'build4_4_progressive_synthesis_test.js',
  'compress_all_remaining_test.js',
  'compression_estimate_test.js',
  'folders_test.js',
  'library_list_counts_test.js',
  'lens_edit_test.js',
  'lens_undo_edit_test.js',
  'quote_placement_test.js',
  'annotations_test.js',
  'replace_duplicate_test.js',
  'plain_error_test.js',
  'dossier_retry_test.js',
  'import_retry_test.js',
  'compression_honesty_test.js',
  'data_safety_test.js',
  'import_fixes_test.js',
  'library_data_fixes_test.js',
  'v101_polish_verification_test.js',
  'annotation_ranges_test.js',
  'chapter_title_text_test.js',
  'annotations_exports_safety_test.js',
  'background_source_check_test.js',
  'source_check_retry_test.js',
  'shared_card_turns_test.js',
  'provenance_fallback_cjk_test.js',
  'local_model_queue_test.js',
  'turnstile_test.js',
  'window_shown_signal_test.js',
  'lens_blocks_layout_test.js',
  'sidebar_layout_test.js',
  'compare_layout_test.js',
  'source_coverage_test.js',
  'glossary_test.js',
  'name_index_test.js',
  'references_test.js',
  'references_export_test.js',
  'name_mentions_test.js',
  'distill_test.js',
  'key_items_test.js',
  'build4_5_bge_migration_test.js',
  'build4_14_eval_harness_test.js',
  'build4_19_contract_test.js',
  'build4_15_parser_stress_test.js',
  'build4_15b_front_matter_filter_test.js',
  'front_essay_test.js',
  'build5_1a_bibliographic_test.js',
  'build5_1b_provenance_test.js',
  'arbiter_answer_test.js',
  'sentence_sources_test.js',
  'sentence_anchors_test.js',
  'sentence_link_catch_up_test.js',
  'build5_3_library_split_test.js',
  'phase5_6_validation_test.js',
  'phase5_7_ocr_test.js',
  'phase5_7_2_nlp_test.js',
  'phase5_7_2_embed_test.js',
  'phase5_7_2_parallel_test.js',
  'phase5_8_0j_chatlog_detect_test.js',
  'phase5_8_0j_legacy_font_test.js',
  'f32_section_classifier_test.js',
  'f32_1_structure_detector_test.js',
  'f31_math_extractor_test.js',
  'f34_rerank_batch_test.js',
  'f33_surrogate_sanitize_test.js',
  'f32_3_toc_chapter_builder_test.js',
  'f34_1a_rerank_multi_test.js',
  'rerank_recovery_test.js',
  'f32_3a_page_tracking_test.js',
  'f37_python_embedder_default_test.js',
  'f37_2_embed_batch_size_test.js',
  'f_ollama_provider_test.js',
  'f_source_check_route_test.js',
  'f37_5_pipeline_reliability_test.js',
  'f38_manual_resynthesize_test.js',
  'f43_node_lifecycle_test.js',
  'f49_synopsis_retry_test.js',
  'f51a_encoding_detection_test.js',
  'f51c_txt_import_test.js',
  'f51e_single_chapter_outline_test.js',
  'tier2_chardet_encoding_test.js',
  'import_queue_pipeline_test.js',
  'web_expanded_search_test.js',
  'web_search_unanswered_test.js',
  'lens_length_test.js',
  'f63_settings_service_test.js',
  'security_redaction_test.js',
  'security_api_test.js',
  'security_model_manifest_test.js',
  'f52_schema_and_lifecycle_test.js',
  'f52_endpoints_test.js',
  'f52_delete_resynthesis_recovery_test.js',
  'llm_usage_ledger_test.js',
  'f54_synopsis_regenerate_test.js',
  'f58_1_dossier_dedup_test.js',
  'f81_lens_reading_time_test.js',
  'f79b_append_source_test.js',
  'dossier_lens_update_test.js',
  'f85_kokoro_tts_sidecar_test.js',
  'tts_voice_load_wait_test.js',
  'voice_load_text_test.js',
  'system_voice_speed_test.js',
  's13_resource_manager_test.js',
  'final_polish_verification_test.js',
  'tts_and_library_fix_test.js',
  'security_redos_table_test.js',
  'security_ssrf_test.js',
  'hostile_html_test.js',
  'security_path_traversal_test.js',
  'p2_app_paths_test.js',
  'p2_keychain_test.js',
  'p2_parent_watchdog_test.js',
  'ingest_robustness_test.js',
  'md_structure_blocks_test.js',
  'math_spans_test.js',
  'math_synthesis_test.js',
  'figure_check_test.js',
  'source_lists_test.js',
  'completeness_test.js',
  'names_test.js',
  'source_notes_test.js',
  'table_figures_test.js',
  'chunk_no_lost_text_test.js',
  'short_text_test.js',
  'math_macros_test.js',
  'pdf_layout_test.js',
  'pdf_tables_test.js',
  'pdf_tables_sidecar_test.js',
  'import_progress_test.js',
  'import_progress_text_test.js',
  'model_activity_test.js',
];

// Suites that need the Python sidecar's models: without it they fail, or pass
// only after waiting out sidecar retry loops (90-300 s each). Measured
// 2026-11-30 by running every suite with no sidecar; the other suites passed
// in 27 s in total. --fast skips these. A new suite that needs the sidecar
// shows up as a failure or a slow suite in `npm run test:fast`; add it here.
const MODEL_SUITES = new Set([
  'build3b_test.js',
  'build3b_finalization_test.js',
  'build4_1_editorial_intelligence_test.js',
  'build4_2a_planner_test.js',
  'build4_2bc_single_book_test.js',
  'build4_editorial_synthesis_test.js',
  'build4_4_progressive_synthesis_test.js',
  'build4_5_bge_migration_test.js',
  'build4_15b_front_matter_filter_test.js',
  'build5_1b_provenance_test.js',
  'f54_synopsis_regenerate_test.js',
  'f79b_append_source_test.js',
  'dossier_lens_update_test.js',
  'f81_lens_reading_time_test.js',
  'phase5_6_validation_test.js',
  'lens_export_pdf_test.js', // no models, but the sidecar lays out the PDF
  'pdf_tables_sidecar_test.js', // no models, but the sidecar finds the tables
]);

const FAST = process.argv.includes('--fast');

const NETWORK_SUITES = [
  'build3a_test.js',
];

function checkOnline() {
  if (process.env.OFFLINE === '1' || process.env.OFFLINE === 'true') {
    return false;
  }
  const check = spawnSync(process.execPath, [
    '-e',
    'require("node:dns").lookup("en.wikipedia.org", (err) => process.exit(err ? 1 : 0))',
  ], { timeout: 2000 });
  return check.status === 0;
}

function checkSidecarRunning(port = 8765) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/v1/health`, (res) => {
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureSidecar() {
  const isRunning = await checkSidecarRunning();
  if (isRunning) {
    return null;
  }

  const venvPythonWin = path.join(ROOT, 'sidecars', 'python', '.venv', 'Scripts', 'python.exe');
  const venvPythonPosix = path.join(ROOT, 'sidecars', 'python', '.venv', 'bin', 'python');
  const pythonBin = fs.existsSync(venvPythonWin) ? venvPythonWin : (fs.existsSync(venvPythonPosix) ? venvPythonPosix : null);
  if (!pythonBin) {
    process.stderr.write('[Test Runner] Warning: no sidecar venv at sidecars/python/.venv; sidecar-dependent suites will run without it.\n');
    return null;
  }

  const mainScript = path.join(ROOT, 'sidecars', 'python', 'main.py');
  if (!fs.existsSync(mainScript)) {
    return null;
  }

  process.stdout.write('[Test Runner] Python sidecar not detected on 127.0.0.1:8765. Launching background instance...\n');
  const sidecarChild = spawn(pythonBin, [mainScript, '--port', '8765'], {
    cwd: ROOT,
    stdio: 'ignore',
  });
  sidecarChild.on('error', (err) => {
    process.stderr.write(`[Test Runner] Warning: could not start Python sidecar (${err.code || err.message}).\n`);
  });

  const cleanup = () => {
    try {
      if (sidecarChild && !sidecarChild.killed) {
        sidecarChild.kill('SIGTERM');
      }
    } catch (_) {}
  };

  process.on('exit', cleanup);
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  const start = Date.now();
  while (Date.now() - start < 30000) {
    await new Promise((r) => setTimeout(r, 600));
    if (await checkSidecarRunning()) {
      process.stdout.write('[Test Runner] Python sidecar successfully started on port 8765.\n');
      return sidecarChild;
    }
  }

  process.stderr.write('[Test Runner] Warning: Python sidecar did not signal ready within 30s; proceeding with test execution.\n');
  return sidecarChild;
}

async function main() {
  // UI contrast gate (Phase 3): fast and offline, so it runs before the sidecar starts.
  process.stdout.write(`\n=== check-contrast.mjs ===\n`);
  const contrast = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-contrast.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (contrast.status !== 0) {
    process.stderr.write(`\nFAILED: CONTRAST GATE - exited with code ${contrast.status}\n`);
    process.exit(contrast.status || 1);
  }

  // House-style gate (Phase 4): no icon packages; no hex or palette colours in migrated screens.
  process.stdout.write(`\n=== check-ui-literals.mjs ===\n`);
  const literals = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-ui-literals.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (literals.status !== 0) {
    process.stderr.write(`\nFAILED: UI LITERALS GATE - exited with code ${literals.status}\n`);
    process.exit(literals.status || 1);
  }

  // Icon gate: the committed icons are the current render, legible at 16, 24 and 32 px, and distinct.
  process.stdout.write(`\n=== tools/icon/ui/build.mjs --check ===\n`);
  const icons = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'icon', 'ui', 'build.mjs'), '--check'], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  if (icons.status !== 0) {
    process.stderr.write(`\nFAILED: ICON GATE - exited with code ${icons.status}\n`);
    process.exit(icons.status || 1);
  }

  // Website docs gate: docs/site/dunnelens/ stays publishable under the DunneCorp site's rules.
  process.stdout.write(`\n=== check-site-docs.mjs ===\n`);
  const siteDocs = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'check-site-docs.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (siteDocs.status !== 0) {
    process.stderr.write(`\nFAILED: SITE DOCS GATE - exited with code ${siteDocs.status}\n`);
    process.exit(siteDocs.status || 1);
  }

  if (FAST) {
    // A closed port: sidecar clients fail at once instead of starting or
    // waiting for one.
    process.env.PYTHON_SIDECAR_URL = 'http://127.0.0.1:9';
    process.env.OFFLINE = '1';
  }
  const spawnedSidecar = FAST ? null : await ensureSidecar();

  let passed = 0;
  let skipped = 0;
  let modelSkipped = 0;

  try {
    for (const name of SUITES) {
      const testPath = path.join(ROOT, 'backend', 'tests', name);

      if (FAST && MODEL_SUITES.has(name)) {
        modelSkipped += 1;
        continue;
      }

      process.stdout.write(`\n=== ${name} ===\n`);

      const result = spawnSync(process.execPath, [testPath], {
        stdio: 'inherit',
        cwd: ROOT,
        timeout: TIMEOUT_MS,
        killSignal: 'SIGTERM',
      });

      const timedOut = result.error && result.error.code === 'ETIMEDOUT';

      if (timedOut) {
        process.stderr.write(`\nFAILED: ${name} - timed out after ${TIMEOUT_MS / 1000}s\n`);
        process.exit(1);
      }

      if (result.error) {
        process.stderr.write(`\nFAILED: ${name} - spawn error: ${result.error.message}\n`);
        process.exit(1);
      }

      if (result.status !== 0) {
        process.stderr.write(`\nFAILED: ${name} - exited with code ${result.status}\n`);
        process.exit(1);
      }

      passed += 1;
    }

    const isOnline = checkOnline();

    for (const name of NETWORK_SUITES) {
      process.stdout.write(`\n=== ${name} ===\n`);

      if (!isOnline) {
        process.stdout.write(`SKIPPED: ${name} - network required (offline)\n`);
        skipped += 1;
        continue;
      }

      const testPath = path.join(ROOT, 'backend', 'tests', name);

      const result = spawnSync(process.execPath, [testPath], {
        stdio: 'inherit',
        cwd: ROOT,
        timeout: TIMEOUT_MS,
        killSignal: 'SIGTERM',
      });

      const timedOut = result.error && result.error.code === 'ETIMEDOUT';

      if (timedOut) {
        process.stderr.write(`\nFAILED: ${name} - timed out after ${TIMEOUT_MS / 1000}s\n`);
        process.exit(1);
      }

      if (result.error) {
        process.stderr.write(`\nFAILED: ${name} - spawn error: ${result.error.message}\n`);
        process.exit(1);
      }

      if (result.status !== 0) {
        process.stderr.write(`\nFAILED: ${name} - exited with code ${result.status}\n`);
        process.exit(1);
      }

      passed += 1;
    }

    process.stdout.write(`\n=== run-corpus-tests.js ===\n`);
    const corpusScript = path.join(ROOT, 'scripts', 'run-corpus-tests.js');
    const corpusResult = spawnSync(process.execPath, [corpusScript], {
      stdio: 'inherit',
      cwd: ROOT,
      timeout: TIMEOUT_MS,
      killSignal: 'SIGTERM',
    });

    const corpusTimedOut = corpusResult.error && corpusResult.error.code === 'ETIMEDOUT';
    if (corpusTimedOut) {
      process.stderr.write(`\nFAILED: CORPUS GATE - timed out after ${TIMEOUT_MS / 1000}s\n`);
      process.exit(1);
    }

    if (corpusResult.error) {
      process.stderr.write(`\nFAILED: CORPUS GATE - spawn error: ${corpusResult.error.message}\n`);
      process.exit(1);
    }

    if (corpusResult.status !== 0) {
      process.stderr.write(`\nFAILED: CORPUS GATE - exited with code ${corpusResult.status}\n`);
      process.exit(corpusResult.status || 1);
    }

    if (FAST) {
      process.stdout.write(`\nFAST: ${passed} UNIT SUITES + 1 CORPUS GATE PASS (skipped ${modelSkipped} model-backed, ${skipped} network; run npm test before committing)\n`);
    } else if (skipped > 0) {
      process.stdout.write(`\nALL ${passed} UNIT SUITES (${skipped} skipped: network required) + 1 CORPUS GATE PASS\n`);
    } else {
      process.stdout.write(`\nALL ${passed} UNIT SUITES + 1 CORPUS GATE PASS\n`);
    }
    process.exit(0);
  } finally {
    if (spawnedSidecar && !spawnedSidecar.killed) {
      try {
        spawnedSidecar.kill('SIGTERM');
      } catch (_) {}
    }
  }
}

main().catch((err) => {
  process.stderr.write(`\nFATAL TEST RUNNER ERROR: ${err.message}\n`);
  process.exit(1);
});
