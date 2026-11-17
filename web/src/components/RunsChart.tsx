import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
} from "recharts";

import { formatDay } from "@/lib/format";
import { CHART_COLORS, useTheme } from "@/lib/theme";

export function RunsChart({
  data,
}: {
  data: Array<{ day: string; ok: number; error: number }>;
}) {
  const { resolved } = useTheme();
  const colors = CHART_COLORS[resolved];
  const total = data.reduce((sum, item) => sum + item.ok + item.error, 0);
  const failed = data.reduce((sum, item) => sum + item.error, 0);

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[10px] uppercase tracking-[0.16em] text-faint">
            Запуски за 14 дней
          </div>
          <div className="mt-1 flex items-baseline gap-3">
            <span className="font-serif text-4xl tabular-nums">{total}</span>
            <span className="text-sm text-muted">
              {failed ? `${failed} с ошибкой` : "без ошибок"}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-4 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ background: colors.ok }} />
            успешно
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ background: colors.error }} />
            с ошибкой
          </span>
        </div>
      </div>

      <div className="mt-4 h-[220px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }} barGap={2}>
            <CartesianGrid stroke={colors.grid} vertical={false} />
            <XAxis
              dataKey="day"
              tickFormatter={formatDay}
              tick={{ fill: colors.axis, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              interval="preserveStartEnd"
            />
            <Tooltip
              cursor={{ fill: colors.grid }}
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null;
                const ok = payload.find((item) => item.dataKey === "ok")?.value ?? 0;
                const error = payload.find((item) => item.dataKey === "error")?.value ?? 0;
                return (
                  <div
                    className="rounded-xl border border-border px-3 py-2 text-xs shadow-xl"
                    style={{ background: colors.tooltip, color: colors.tooltipText }}
                  >
                    <div className="mb-1 font-medium">{formatDay(String(label))}</div>
                    <div className="flex items-center gap-1.5">
                      <span className="size-1.5 rounded-full" style={{ background: colors.ok }} />
                      успешно: {String(ok)}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5">
                      <span className="size-1.5 rounded-full" style={{ background: colors.error }} />
                      ошибок: {String(error)}
                    </div>
                  </div>
                );
              }}
            />
            <Bar dataKey="ok" stackId="runs" fill={colors.ok} radius={[3, 3, 0, 0]} />
            <Bar dataKey="error" stackId="runs" fill={colors.error} radius={[3, 3, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
