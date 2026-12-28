import { Database } from "bun:sqlite";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fetchEdgeEverApp } from "../apps/api/src/index.ts";
import { createSelfHostedStorageAdapter } from "../apps/api/src/self-hosted-storage-adapter.ts";
import { findLocalD1DatabasePaths, LOCAL_DEV_STATE_PATH } from "./local-dev.mjs";

const sourceState = process.env.EDGE_EVER_E2E_SOURCE_STATE || LOCAL_DEV_STATE_PATH;
const databasePaths = findLocalD1DatabasePaths(sourceState);
if (databasePaths.length !== 1) {
  throw new Error(`Expected one local D1 database, found ${databasePaths.length}`);
}
const sourceDatabase = databasePaths[0];
const temporaryRoot = await mkdtemp(join(tmpdir(), "edgeever-async-delete-e2e-"));
const databasePath = join(temporaryRoot, "edgeever.sqlite");

await cp(sourceDatabase, databasePath);
for (const suffix of ["-wal", "-shm"]) {
  try {
    await cp(`${sourceDatabase}${suffix}`, `${databasePath}${suffix}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

const sqlite = new Database(databasePath, { create: true });
const migrationRows = sqlite.query("SELECT name FROM d1_migrations").all();
const migrationNames = new Set(migrationRows.map((row) => row.name));
for (const name of [
  "0001_initial.sql",
  "0002_auth.sql",
  "0003_search_and_trash.sql",
  "0004_memo_revision_metadata.sql",
  "0005_default_uncategorized_notebook.sql",
  "0006_default_notebook_set.sql",
  "0007_api_token_value.sql",
  "0009_drop_profile_snapshots.sql",
  "0010_restore_default_inbox_notebook.sql",
  "0011_memo_edit_sessions.sql",
  "0012_multi_user_workspaces.sql",
  "0013_mobile_sync_changes.sql",
  "0014_repair_seed_memo_content_hash.sql",
  "0015_auth_session_devices.sql",
  "0016_templates.sql",
  "0017_seed_default_templates.sql",
  "0018_fix_seed_template_markdown.sql",
  "0019_auth_session_metadata.sql",
  "0020_auth_login_attempts.sql",
  "0021_memo_import_sources.sql",
  "0022_memo_shares.sql",
  "0023_instance_object_storage.sql",
  "0024_ai_model_configs.sql",
  "0025_ai_providers_and_models.sql",
  "0026_ai_prompt_templates.sql",
  "0027_seed_default_ai_prompts.sql",
  "0028_seed_remaining_ai_prompts.sql",
  "0029_ai_prompt_behavior_and_localization.sql",
  "0030_unify_editable_note_templates.sql",
  "0031_limit_default_memo_templates.sql",
  "0032_limit_default_ai_prompts.sql",
  "0033_ai_tag_suggestion_prompt.sql",
  "0034_search_documents_and_maintenance_leases.sql",
  "0035_normalized_memo_tags.sql",
  "0036_resource_multipart_uploads.sql",
  "0037_scheduled_plugin_tasks.sql",
  "0038_plugin_owned_schedules.sql",
  "0039_scheduled_task_run_retention.sql",
  "0040_companion_memory.sql",
  "0041_companion_actions.sql",
  "0042_companion_tool_execution.sql",
  "0043_companion_discovery.sql",
  "0044_companion_discovery_input_hash.sql",
  "0045_companion_learning.sql",
  "0046_restore_workspace_inbox_identity.sql",
  "0047_replace_social_ai_prompts.sql",
  "0048_workspace_extensions.sql",
  "0049_companion_agent_run.sql",
  "0050_companion_process_text.sql",
  "0051_companion_agent_session.sql",
  "0052_memo_share_passwords.sql",
  "0053_collapse_duplicate_inbox_notebooks.sql",
  "0054_user_note_body_font.sql",
  "0055_table_forms.sql",
  "0056_user_note_prose.sql",
  "0057_companion_attachments.sql",
  "0058_retire_emerald_note_palette.sql",
  "0059_retire_custom_note_palette.sql",
  "0060_ai_transcription_settings.sql",
  "0061_video_transcript_jobs.sql",
  "0062_ai_transcription_providers.sql",
  "0063_ai_transcription_provider_standard.sql",
  "0064_retire_video_transcription.sql",
  "0065_restore_speech_transcription.sql",
  "0066_poster_render_jobs.sql",
  "0067_notebook_shares.sql",
  "0068_notebook_share_passwords.sql",
  "0069_share_password_encryption.sql",
  "0070_workspace_seed_localization.sql",
  "0071_fix_welcome_memo_markdown.sql",
  "0072_public_notebook_sites.sql",
  "0073_notebook_appearance.sql",
  "0074_notebook_bold.sql",
  "0075_notebook_text_color.sql",
  "0076_notebook_icon_inverted.sql",
  "0077_notebook_row_inverted.sql",
  "0078_clear_default_notebook_colors.sql",
  "0079_workspace_example_seeds.sql",
  "0080_backup_revision.sql",
  "0081_memo_share_slugs.sql",
  "0082_memo_share_options.sql",
  "0083_memo_share_presentation.sql",
  "0084_scheduled_run_counts.sql",
  "0085_export_cursor_index.sql",
  "0086_memo_id_pagination_index.sql",
  "0087_memo_share_expiry_views.sql",
  "0088_user_totp.sql",
  "0089_user_totp_flow_binding.sql",
  "0090_user_totp_setup_id.sql",
  "0091_ai_model_output_budgets.sql",
  "0092_ai_model_detected_capabilities.sql",
  "0093_pending_resources.sql",
  "0094_publish_images.sql",
  "0095_publish_animated_images.sql",
  "0096_api_token_notebook_access.sql",
  "0097_api_token_notebook_default_access.sql",
  "0098_api_token_notebook_whitelist.sql",
  "0099_api_token_notebook_whitelist_format.sql",
  "0100_shared_table_records.sql",
  "0101_shared_table_memo_references.sql",
  "0102_shared_table_sync_receipts.sql",
  "0103_shared_table_current_memo_reads.sql",
  "0104_chunked_table_backups.sql",
  "0105_deduplicate_table_backup_staging.sql",
  "0106_online_table_migration.sql",
  "0107_table_migration_guards.sql",
  "0108_active_table_backfill.sql",
  "0109_search_segmentation.sql",
  "0110_internal_shares.sql",
  "0111_connectors.sql",
  "0112_connector_bidirectional_sync.sql",
  "0113_memo_title_keys.sql",
  "0114_memo_title_feed.sql",
  "0115_note_prose_code_collapse.sql",
  "0116_table_row_pages.sql",
  "0117_all_notes_hidden_notebooks.sql",
  "0118_resource_download_tokens.sql",
  "0119_table_property_history.sql",
  "0120_table_functions.sql",
  "0121_table_history_deletion_cycles.sql",
  "0122_table_history_restorations.sql",
  "0123_attachment_library.sql",
  "0124_share_management.sql",
  "0124_table_page_notebook.sql",
  "0125_api_token_encryption.sql",
  "0125_share_management_queries.sql",
  "0126_mcp_oauth.sql",
  "0126_share_privacy_and_tracking.sql",
  "0127_mcp_oauth_private_key_jwt.sql",
  "0128_user_avatar_url.sql",
]) {
  if (!migrationNames.has(name)) {
    sqlite.query("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
  }
}
sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
sqlite.close();

const runtimeDatabase = new Database(databasePath, { readwrite: true });
const environment = {
  storage: createSelfHostedStorageAdapter(runtimeDatabase, join(temporaryRoot, "resources")),
  EDGE_EVER_ALLOW_UNAUTHENTICATED: "true",
  EDGE_EVER_RUNTIME: "self-hosted-bun",
};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 8787,
  fetch: (request) => fetchEdgeEverApp(
    request,
    environment,
    { waitUntil() {}, passThroughOnException() {} },
  ),
});

process.on("SIGINT", async () => {
  await server.stop();
  runtimeDatabase.close();
  await rm(temporaryRoot, { recursive: true, force: true });
  process.exit();
});

console.log(`Prepared isolated E2E API at ${server.url}`);
console.log(`Temporary data: ${temporaryRoot}`);
console.log(`Database: ${basename(databasePath)}`);
