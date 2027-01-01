-- Databases that already executed the pre-fix local attachment migration
-- rebuilt resources without the upstream timestamp column. Fresh databases
-- and complete upgrades preserve it through 9901.
SELECT CASE
  WHEN EXISTS (
    SELECT 1 FROM pragma_table_info('resources') WHERE name = 'source_modified_at'
  )
  THEN NULL
  ELSE '9906 requires resources.source_modified_at; replay the failed pre-fix migration without recording it.'
END;
