'use server';

import { createClient } from '@/lib/supabase/server';
import { revalidatePath } from 'next/cache';
import type { ActionState } from '@/types/global';
import type { UpdateTaskColumnInput } from '../types/kanban.types';

const workflowMessages = new Set([
  'Task harus menyelesaikan tahap development dan lulus review pengujian QA sebelum dipindahkan ke kolom Done.',
  'Seluruh checklist subtask pengujian wajib diselesaikan sebelum task dinyatakan Passed QA atau dipindahkan ke kolom Done.',
  'Seluruh checklist subtask pengujian wajib diselesaikan sebelum task dinyatakan Passed QA.',
]);

/**
 * Server action to update a task's column when moved across Kanban board.
 * Enforces user authentication and Supabase Row Level Security.
 */
export async function updateTaskColumnAction({
  taskId,
  targetColumnId,
}: UpdateTaskColumnInput): Promise<
  ActionState<{ id: string; columnId: string }>
> {
  if (!taskId || !targetColumnId) {
    return {
      success: false,
      error: { _form: ['Task ID dan target Column ID harus disediakan.'] },
    };
  }

  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return {
        success: false,
        error: { _form: ['Sesi login tidak valid atau telah berakhir.'] },
      };
    }

    const [task, column] = await Promise.all([
      supabase
        .from('tasks')
        .select('project_id')
        .eq('id', taskId)
        .maybeSingle(),
      supabase
        .from('board_columns')
        .select('project_id')
        .eq('id', targetColumnId)
        .maybeSingle(),
    ]);
    const projectId = task.data?.project_id;
    if (
      task.error ||
      column.error ||
      !projectId ||
      column.data?.project_id !== projectId
    ) {
      return {
        success: false,
        error: {
          _form: ['Task atau kolom tujuan tidak tersedia dalam project ini.'],
        },
      };
    }

    const { data, error: updateError } = await supabase
      .from('tasks')
      .update({
        column_id: targetColumnId,
        updated_at: new Date().toISOString(),
      })
      .eq('id', taskId)
      .eq('project_id', projectId)
      .select('id, column_id')
      .maybeSingle();

    if (updateError || !data) {
      return {
        success: false,
        error: {
          _form: [
            updateError?.code === '23514' &&
            workflowMessages.has(updateError.message)
              ? updateError.message
              : 'Task tidak dapat dipindahkan. Periksa akses Anda dan segarkan board.',
          ],
        },
      };
    }

    revalidatePath(`/projects/${projectId}`);
    revalidatePath('/tasks');
    revalidatePath(`/tasks/${data.id}`);

    return {
      success: true,
      data: {
        id: data.id,
        columnId: data.column_id,
      },
    };
  } catch {
    return {
      success: false,
      error: {
        _form: ['Terjadi kesalahan sistem saat sinkronisasi task ke database.'],
      },
    };
  }
}
