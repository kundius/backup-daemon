import { useMemo, useState } from "react";
import { Check, ChevronDown, Copy, KeyRound, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";

import { Field } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ApiError, type CreatedSshKey, type SshKeyInfo } from "@/lib/api";
import { useCreateSshKey, useSshKeys } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { suggestKeyName, validateKeyName } from "@shared/keys";

function randomHex(bytes = 4): string {
  const view = new Uint8Array(bytes);
  crypto.getRandomValues(view);
  return Array.from(view, (value) => value.toString(16).padStart(2, "0")).join("");
}

function messageOf(error: unknown): string {
  if (error instanceof ApiError) {
    const payload = error.payload as { error?: string } | undefined;
    if (payload?.error) return payload.error;
  }
  return error instanceof Error ? error.message : "не удалось создать ключ";
}

async function copyToClipboard(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(label);
  } catch {
    toast.error("Не удалось скопировать");
  }
}

export function KeyField({
  value,
  onChange,
  clientName,
}: {
  value: string;
  onChange: (value: string) => void;
  clientName: string;
}) {
  const keysQuery = useSshKeys();
  const createKey = useCreateSshKey();

  const [pickerOpen, setPickerOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedSshKey | null>(null);
  const [showOther, setShowOther] = useState(false);

  const keys = useMemo(() => keysQuery.data?.keys ?? [], [keysQuery.data]);
  const others = useMemo(() => keysQuery.data?.other ?? [], [keysQuery.data]);
  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return keys;
    return keys.filter((key) => key.name.toLowerCase().includes(needle));
  }, [keys, filter]);
  const filteredOthers = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return others;
    return others.filter((key) => key.name.toLowerCase().includes(needle));
  }, [others, filter]);

  const openPicker = () => {
    setFilter("");
    setShowOther(false);
    setPickerOpen(true);
  };

  const openCreate = () => {
    setName(suggestKeyName(clientName, randomHex()));
    setNameError(null);
    setCreateError(null);
    setCreated(null);
    setCreateOpen(true);
  };

  const submit = async () => {
    const problem = validateKeyName(name);
    if (problem) {
      setNameError(problem);
      return;
    }
    setNameError(null);
    setCreateError(null);
    try {
      const result = await createKey.mutateAsync({
        name: name.trim(),
        client: clientName,
      });
      setCreated(result);
      onChange(result.path);
      toast.success("Ключ создан");
    } catch (error) {
      setCreateError(messageOf(error));
    }
  };

  const ready = keysQuery.data?.sshKeygen ?? true;
  const dirLabel = keysQuery.data?.dir ?? "~/.ssh/backups";

  const renderKey = (key: SshKeyInfo) => {
    const active = value === key.path;
    return (
      <button
        key={key.name}
        type="button"
        onClick={() => {
          onChange(key.path);
          setPickerOpen(false);
        }}
        className={cn(
          "flex w-full items-start justify-between gap-3 rounded-xl border px-3 py-2 text-left transition-colors",
          active
            ? "border-accent/50 bg-accent/10"
            : "border-border bg-surface-2/40 hover:bg-surface-2",
        )}
      >
        <div className="min-w-0">
          <div className="truncate font-mono text-[13px]">{key.name}</div>
          <div className="truncate text-xs text-faint">
            {key.fingerprint ?? "нет .pub — отпечаток недоступен"}
          </div>
        </div>
        {active ? <Check className="mt-0.5 size-4 shrink-0 text-accent" /> : null}
      </button>
    );
  };

  return (
    <>
      <div className="flex flex-wrap items-start gap-2">
        <Input
          className="min-w-[12rem] flex-1 font-mono text-[13px]"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="выберите или создайте ключ"
          spellCheck={false}
        />
        <Button type="button" variant="secondary" onClick={openPicker}>
          <KeyRound /> Выбрать
        </Button>
        <Button type="button" variant="secondary" onClick={openCreate}>
          <Plus /> Создать
        </Button>
      </div>

      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ключ SSH</DialogTitle>
            <DialogDescription>
              {dirLabel} · ключи без парольной фразы
            </DialogDescription>
          </DialogHeader>

          <Input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Поиск по имени"
            autoFocus
          />

          <div className="mt-3 max-h-[45vh] space-y-3 overflow-y-auto">
            {keysQuery.isLoading ? (
              <div className="py-6 text-center text-sm text-faint">Читаю…</div>
            ) : (
              <>
                <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-faint">
                  {dirLabel}
                </div>
                {filtered.length === 0 ? (
                  <div className="rounded-xl border border-border bg-surface-2/40 px-3 py-6 text-center text-sm text-muted">
                    {keys.length ? "Ничего не найдено" : "Ключей нет. Создайте новый."}
                  </div>
                ) : (
                  filtered.map(renderKey)
                )}

                {filteredOthers.length ? (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowOther((value) => !value)}
                      className="flex w-full items-center justify-between gap-2 rounded-xl px-1 py-1 text-left text-xs text-muted transition-colors hover:text-text"
                    >
                      <span>
                        Другие ключи в {keysQuery.data?.rootDir ?? "~/.ssh"} (
                        {filteredOthers.length})
                      </span>
                      <ChevronDown
                        className={cn(
                          "size-3.5 shrink-0 transition-transform",
                          showOther && "rotate-180",
                        )}
                      />
                    </button>
                    {showOther ? (
                      <div className="mt-2 space-y-2">
                        {filteredOthers.map(renderKey)}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={() => setPickerOpen(false)}>
              Закрыть
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setPickerOpen(false);
                openCreate();
              }}
            >
              <Plus /> Создать новый
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{created ? "Ключ создан" : "Новый ключ SSH"}</DialogTitle>
            <DialogDescription>
              {created
                ? "Осталось добавить открытый ключ на сервер."
                : "ed25519 без парольной фразы — так демон сможет подключаться сам."}
            </DialogDescription>
          </DialogHeader>

          {created ? (
            <div className="space-y-4">
              <Field label="Файл" hint="путь уже подставлен в форму клиента">
                <div className="rounded-xl border border-border bg-surface-2/40 px-3 py-2 font-mono text-[13px]">
                  {created.path}
                </div>
              </Field>

              <Field
                label="Строка для authorized_keys"
                hint="добавьте её на сервер в ~/.ssh/authorized_keys (или в панель хостинга)"
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1 break-all rounded-xl border border-border bg-surface-2/40 px-3 py-2 font-mono text-[11px] leading-relaxed">
                    {created.authorizedKeysLine}
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="icon"
                    title="Копировать"
                    onClick={() =>
                      void copyToClipboard(
                        created.authorizedKeysLine,
                        "Строка скопирована",
                      )
                    }
                  >
                    <Copy />
                  </Button>
                </div>
              </Field>

              {created.fingerprint ? (
                <Field label="Отпечаток">
                  <div className="break-all font-mono text-[11px] text-muted">
                    {created.fingerprint}
                  </div>
                </Field>
              ) : null}

              <p className="text-xs text-faint">
                <span className="font-mono">restrict</span> отключает проброс портов, агент, PTY и
                пользовательские rc-файлы — rsync и mysqldump работают без них.
              </p>

              <DialogFooter>
                <Button onClick={() => setCreateOpen(false)}>Готово</Button>
              </DialogFooter>
            </div>
          ) : (
            <>
              <div className="space-y-3">
                <Field
                  label="Имя файла"
                  error={nameError ?? undefined}
                  hint={`появится в ${dirLabel}/${name.trim() || "…"}`}
                >
                  <Input
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      setNameError(null);
                    }}
                    className="font-mono text-[13px]"
                    autoFocus
                    spellCheck={false}
                  />
                </Field>

                {createError ? (
                  <div className="rounded-xl border border-danger/25 bg-danger/8 px-3 py-2 text-xs text-danger">
                    {createError}
                  </div>
                ) : null}

                {!ready ? (
                  <div className="rounded-xl border border-danger/25 bg-danger/8 px-3 py-2 text-xs text-danger">
                    ssh-keygen не найден. Установите openssh-client.
                  </div>
                ) : null}
              </div>

              <DialogFooter>
                <Button variant="ghost" onClick={() => setCreateOpen(false)}>
                  Отмена
                </Button>
                <Button
                  onClick={() => void submit()}
                  disabled={createKey.isPending || !ready}
                >
                  {createKey.isPending ? (
                    <>
                      <Loader2 className="animate-spin" /> Создаю…
                    </>
                  ) : (
                    "Создать"
                  )}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
