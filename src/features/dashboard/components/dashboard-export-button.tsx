'use client';

import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import { Download, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

const contentTypes = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};
type ExportFormat = keyof typeof contentTypes;

interface DashboardExportButtonProps {
  className?: string;
  variant?: 'header' | 'toolbar';
}

export function DashboardExportButton({
  className = '',
  variant = 'header',
}: DashboardExportButtonProps) {
  const searchParams = useSearchParams();
  const [exporting, setExporting] = React.useState<ExportFormat | null>(null);

  const handleExport = async (format: ExportFormat) => {
    if (exporting) return;

    setExporting(format);
    const toastId = toast.loading('Menyiapkan file ekspor laporan performa...');

    try {
      const q = searchParams.get('q');
      const year = searchParams.get('year');
      const team = searchParams.get('team') ?? searchParams.get('teamId');

      const params = new URLSearchParams({ format });
      if (q) params.set('q', q);
      if (year) params.set('year', year);
      if (team !== null) params.set('team', team);

      const response = await fetch(`/api/dashboard/export?${params}`);
      const mime = response.headers
        .get('Content-Type')
        ?.split(';')[0]
        .trim()
        .toLowerCase();
      if (response.redirected || mime === 'text/html') {
        throw new Error(
          'Sesi unduhan terputus. Muat ulang dashboard lalu coba lagi.'
        );
      }

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(
          errorData.error ||
            `Gagal mengunduh laporan (Status: ${response.status})`
        );
      }

      if (mime !== contentTypes[format]) {
        throw new Error(
          'Format file yang diterima tidak sesuai. Coba unduh laporan lagi.'
        );
      }

      const disposition = response.headers.get('Content-Disposition');
      const filename =
        disposition?.match(/filename="?([^";]+)"?/i)?.[1] ||
        `laporan-performa-dashboard.${format}`;
      const blob = await response.blob();
      const downloadUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => window.URL.revokeObjectURL(downloadUrl), 1000);

      toast.success('Laporan performa kuartalan berhasil diunduh!', {
        id: toastId,
      });
    } catch (err) {
      console.error('Export download error:', err);
      toast.error(
        err instanceof Error
          ? err.message
          : 'Terjadi kesalahan saat mengunduh laporan.',
        { id: toastId }
      );
    } finally {
      setExporting(null);
    }
  };

  const size = variant === 'toolbar' ? 'default' : 'sm';

  return (
    <div
      role="group"
      aria-label="Ekspor laporan performa"
      className="inline-flex items-center gap-1"
    >
      <Button
        type="button"
        size={size}
        className={className || 'text-xs font-semibold'}
        onClick={() => handleExport('xlsx')}
        disabled={!!exporting}
        title="Unduh laporan dengan template Excel (.xlsx)"
      >
        {exporting === 'xlsx' ? (
          <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
        ) : (
          <Download aria-hidden="true" className="size-3.5" />
        )}
        Ekspor Excel
      </Button>
      <Button
        type="button"
        variant="ghost"
        size={size}
        className="text-xs"
        onClick={() => handleExport('csv')}
        disabled={!!exporting}
        aria-label="Ekspor CSV"
        title="Unduh data laporan dalam format CSV"
      >
        {exporting === 'csv' && (
          <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
        )}
        CSV
      </Button>
    </div>
  );
}
