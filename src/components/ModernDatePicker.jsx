import React, { useState } from 'react';
import { Calendar, X, ChevronLeft, ChevronRight } from 'lucide-react';
import { toLocalDateStr, formatDisplayDate } from '../utils/balanceHelpers';

export default function ModernDatePicker({
  value,
  onChange,
  placeholder = 'Select date',
  allowClear = false,
  darkMode,
}) {
  const [open, setOpen] = useState(false);
  const [viewDate, setViewDate] = useState(() => {
    if (value) {
      const [y, m] = String(value).slice(0, 10).split('-').map(Number);
      if (y && m) return new Date(y, m - 1, 1);
    }
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const openPicker = () => {
    if (value) {
      const [y, m] = String(value).slice(0, 10).split('-').map(Number);
      if (y && m) {
        setViewDate(new Date(y, m - 1, 1));
      }
    } else {
      const now = new Date();
      setViewDate(new Date(now.getFullYear(), now.getMonth(), 1));
    }
    setOpen(true);
  };

  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const firstDayWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayStr = toLocalDateStr(new Date());

  const cells = [];
  for (let i = 0; i < firstDayWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  return (
    <>
      <div className="relative flex items-center w-full">
        <button
          type="button"
          onClick={openPicker}
          className={`w-full rounded-xl px-3 py-2.5 text-xs font-medium border flex items-center justify-between gap-2 transition ${
            allowClear && value ? 'pr-8' : ''
          } ${
            darkMode
              ? 'bg-zinc-950 border-zinc-800 text-zinc-100 hover:border-emerald-500'
              : 'bg-slate-50 border-slate-200 text-slate-800 hover:border-emerald-500'
          }`}
        >
          <span className="flex items-center gap-2 truncate">
            <Calendar className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span className={value ? '' : darkMode ? 'text-zinc-500' : 'text-slate-400'}>
              {value ? formatDisplayDate(value) : placeholder}
            </span>
          </span>
        </button>

        {allowClear && value && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
            }}
            className="absolute right-2 p-1 rounded-full hover:bg-slate-200/70 dark:hover:bg-zinc-800 text-slate-400 hover:text-rose-500"
            title="Clear date"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && (
        <div
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-[70] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full max-w-[310px] rounded-3xl p-4 border shadow-2xl space-y-3 ${
              darkMode
                ? 'bg-zinc-900 border-zinc-800 text-zinc-100'
                : 'bg-white border-slate-200 text-slate-900'
            }`}
          >
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setViewDate(new Date(year, month - 1, 1))}
                className={`p-2 rounded-xl border transition ${
                  darkMode
                    ? 'border-zinc-800 hover:bg-zinc-800'
                    : 'border-slate-200 hover:bg-slate-100'
                }`}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="font-bold text-sm">
                {viewDate.toLocaleString('en-US', { month: 'long', year: 'numeric' })}
              </span>
              <button
                type="button"
                onClick={() => setViewDate(new Date(year, month + 1, 1))}
                className={`p-2 rounded-xl border transition ${
                  darkMode
                    ? 'border-zinc-800 hover:bg-zinc-800'
                    : 'border-slate-200 hover:bg-slate-100'
                }`}
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-7 text-center text-[11px] font-semibold text-slate-400">
              {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((wd) => (
                <div key={wd} className="py-1">
                  {wd}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1 text-center">
              {cells.map((day, idx) => {
                if (!day) return <div key={`empty-${idx}`} />;
                const dateStr = toLocalDateStr(new Date(year, month, day));
                const isSelected = String(value || '').slice(0, 10) === dateStr;
                const isToday = todayStr === dateStr;

                return (
                  <button
                    key={dateStr}
                    type="button"
                    onClick={() => {
                      onChange(dateStr);
                      setOpen(false);
                    }}
                    className={`h-9 w-9 mx-auto rounded-full text-xs font-semibold flex items-center justify-center transition ${
                      isSelected
                        ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/30'
                        : isToday
                        ? 'ring-1 ring-emerald-500 text-emerald-600 font-bold'
                        : darkMode
                        ? 'hover:bg-zinc-800 text-zinc-200'
                        : 'hover:bg-slate-100 text-slate-700'
                    }`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>

            <div
              className={`flex items-center justify-between pt-2 border-t text-xs font-semibold ${
                darkMode ? 'border-zinc-800' : 'border-slate-100'
              }`}
            >
              {allowClear ? (
                <button
                  type="button"
                  onClick={() => {
                    onChange('');
                    setOpen(false);
                  }}
                  className="text-slate-400 hover:text-rose-500 px-2 py-1"
                >
                  Clear
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={() => {
                  onChange(todayStr);
                  setOpen(false);
                }}
                className="text-emerald-600 hover:text-emerald-500 px-2 py-1"
              >
                Today
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}