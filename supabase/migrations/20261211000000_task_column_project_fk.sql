-- Run the legacy task check in docs/DATABASE_SCHEMA.md before applying.
alter table public.board_columns
  add constraint board_columns_id_project_id_key unique (id, project_id);

-- Keep a single relationship to board_columns for existing PostgREST embeds.
alter table public.tasks
  alter column project_id set not null,
  drop constraint tasks_column_id_fkey,
  add constraint tasks_column_id_fkey foreign key (column_id, project_id)
    references public.board_columns (id, project_id);

notify pgrst, 'reload schema';
