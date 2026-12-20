import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { photoUrl } from '@/core/api';

/* 基础 UI 组件：全部走 design-tokens 变量，不新增裸色值。 */

type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';

export function Button({
  variant = 'secondary',
  size,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: 'sm';
  children?: ReactNode;
}) {
  const cls = ['btn', `btn-${variant}`, size === 'sm' ? 'btn-sm' : ''].filter(Boolean).join(' ');
  return (
    <button type="button" className={cls} {...rest}>
      {children}
    </button>
  );
}

/**
 * 「导出文件夹」按钮：导出后不再弹提示行，看成品就点它。
 * 放在日期选择器后面，和其它工具条控件同一行、同高。
 */
export function ExportsButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="chip-btn"
      onClick={onClick}
      title="打开导出文件夹"
      aria-label="打开导出文件夹"
    >
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none">
        <path
          d="M1.8 4.2c0-.72.58-1.3 1.3-1.3h3.1c.4 0 .78.18 1.02.5l.72.94c.24.32.62.5 1.02.5h4.96c.72 0 1.3.58 1.3 1.3v5.66c0 .72-.58 1.3-1.3 1.3H3.1c-.72 0-1.3-.58-1.3-1.3V4.2Z"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
      <span>导出文件夹</span>
    </button>
  );
}

export function Badge({
  tone = 'default',
  children,
}: {
  tone?: 'default' | 'red' | 'orange' | 'green' | 'blue';
  children: ReactNode;
}) {
  return <span className={`badge${tone === 'default' ? '' : ` ${tone}`}`}>{children}</span>;
}

export function Field({
  label,
  children,
  span2,
  wide,
  basis,
  addon,
}: {
  label: string;
  children: ReactNode;
  span2?: boolean;
  /** 内容长，在紧凑表单里占双倍宽度（结构形式这类） */
  wide?: boolean;
  /** 紧凑表单里按固定比例分宽：半行 / 三等分（配合 .form-grid.is-dense 使用） */
  basis?: 'half' | 'third';
  /** 标题行右侧的小标记（比如「已存电子签名」的 ✍），放在字段名后面 */
  addon?: ReactNode;
}) {
  const ratio = basis ? ` is-${basis}` : '';
  return (
    <div className={`field${span2 ? ' span-2' : ''}${wide ? ' is-wide' : ''}${ratio}`}>
      <label>
        {label}
        {addon}
      </label>
      {children}
    </div>
  );
}

/** 紧凑表单里的强制换行：把后面的字段推到下一行（工程档案按行成组用） */
export function FormBreak() {
  return <div className="dense-break" aria-hidden="true" />;
}

/**
 * 人员台账里的「这个人存了签名」标记：不可点，只在姓名后面点一下。
 * 上传 / 清除的入口只在「编辑人员」弹窗里，台账表格不占列。
 */
export function SigMark({ name }: { name: string }) {
  return (
    <span className="sig-mark" title={`「${name}」已上传电子签名`} aria-label={`${name} 已上传电子签名`}>
      ✍
    </span>
  );
}

/**
 * 签字位开关：这一栏导出时「贴电子签名」还是「打你输入的名字」。
 *
 * - 只有这个人确实存了签名图时才出现，放在字段名后面
 * - 点一下切换，`on` 时蓝底写「签名」，`off` 时虚线灰底写「文字」，
 *   两种状态在界面上都看得见，不会出现「以为贴了签名其实没有」
 */
export function SigToggle({
  name,
  on,
  onToggle,
}: {
  name: string;
  on: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={`sig-toggle${on ? ' on' : ' off'}`}
      aria-pressed={on}
      aria-label={on ? '这一栏导出时贴电子签名，点一下改用文字' : '这一栏导出时用文字，点一下改贴电子签名'}
      title={
        on
          ? `导出时这一栏贴「${name}」的电子签名，点一下改成打名字`
          : `导出时这一栏打「${name}」三个字，点一下改成贴电子签名`
      }
      onClick={onToggle}
    >
      <span className="sig-ink" aria-hidden="true">
        ✍
      </span>
      <span className="sig-word">{on ? '签名' : '文字'}</span>
    </button>
  );
}

export function Sheet({
  title,
  children,
  footer,
  onClose,
  onBeforeClose,
}: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  /** 关之前问一句：返回 false 就不关。用于「还有没保存的输入」时拦一下，
   *  Esc、点遮罩、右上 ✕ 三个出口都会先过这里，别让用户打了一半的东西悄悄没了。 */
  onBeforeClose?: () => boolean;
}) {
  const tryClose = () => {
    if (onBeforeClose && !onBeforeClose()) return;
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (onBeforeClose && !onBeforeClose()) return;
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onBeforeClose]);

  /*
   * 弹窗挂到 body 上，不留在工具页里：
   * .page-slide 有 transform 动画，position: fixed 会以它（而不是窗口）为参照，
   * 弹窗就会偏到右上角、还被 .canvas 的滚动区裁掉一截。
   */
  return createPortal(
    <div className="backdrop" onClick={tryClose} role="presentation">
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="sheet-head">
          <span className="sheet-title">{title}</span>
          <div style={{ flex: 1 }} />
          <Button variant="quiet" onClick={tryClose} aria-label="关闭">
            ✕
          </Button>
        </header>
        <div className="sheet-body">{children}</div>
        {footer ? <footer className="sheet-foot">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}

/** 表单草稿里有没有还没提交的改动。
 *  编辑既有记录（origin 有值）逐字段比；新增（origin 为空）看有没有填过东西——
 *  只为了「关弹窗前拦一下」，不做业务校验。 */
export function hasEdits<T extends Record<string, unknown>>(
  draft: T | null,
  origin: T | null | undefined,
): boolean {
  if (!draft) return false;
  if (origin) return JSON.stringify(draft) !== JSON.stringify(origin);
  return Object.entries(draft).some(([k, v]) => {
    if (k === 'id' || k === 'projectId' || k === 'parentId') return false;
    if (typeof v === 'number') return v !== 0;
    if (typeof v === 'string') return v.trim() !== '';
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'boolean') return v;
    return v != null;
  });
}

export function Empty({ icon = '◇', title, hint }: { icon?: string; title: string; hint?: string }) {
  return (
    <div className="empty">
      <div className="empty-icon" aria-hidden="true">
        {icon}
      </div>
      <div style={{ fontWeight: 600, color: 'var(--label-primary)' }}>{title}</div>
      {hint ? <div style={{ fontSize: 'var(--text-footnote)' }}>{hint}</div> : null}
    </div>
  );
}

/**
 * 照片框（检查记录与违约处罚共用）：空的时候是虚线占位，点框只做「选中」，
 * 真要弹系统选图框点「＋ 上传」；「＋ 粘贴」直接读剪贴板，选中后 Ctrl+V 也能贴。
 */
export function PhotoBox({
  value,
  label,
  hint,
  active,
  width,
  height,
  fluid,
  plain,
  onSelect,
  onPick,
  onPaste,
  onClear,
  onDropFiles,
}: {
  value: string;
  label: string;
  /** 空框里显示的短文案；不给就只显示「上传 / 粘贴」两个入口 */
  hint?: string;
  active: boolean;
  width: number;
  height: number;
  /** 撑满父容器（4:3），用于表格单元格这种按列宽自适应的场景 */
  fluid?: boolean;
  /** 表格里用：空框是一块浅灰底，不画虚线 */
  plain?: boolean;
  /** 点框内任意非按钮区域：只选中这个框，之后可 Ctrl+V */
  onSelect: () => void;
  /** 点「＋ 上传」：才弹系统选图框 */
  onPick: () => void;
  /** 点「＋ 粘贴」：从剪贴板取图 */
  onPaste: () => void;
  onClear: () => void;
  onDropFiles?: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <div
      style={
        fluid
          ? { position: 'relative', lineHeight: 0, width: '100%', paddingTop: '75%' }
          : { position: 'relative', display: 'inline-block', lineHeight: 0, width }
      }
    >
      <div
        onClick={onSelect}
        onDragOver={(e) => {
          if (!onDropFiles) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          if (!onDropFiles) return;
          e.preventDefault();
          setOver(false);
          onSelect();
          const files = Array.from(e.dataTransfer?.files ?? []).filter((f) =>
            f.type.startsWith('image/'),
          );
          if (files.length > 0) onDropFiles(files);
        }}
        aria-label={active ? `${label}（已选中，可 Ctrl+V 粘贴）` : label}
        title={active ? `${label}：已选中，Ctrl+V 可直接粘贴` : `${label}：点框选中后可粘贴，或点「上传」`}
        style={{
          position: fluid ? 'absolute' : undefined,
          inset: fluid ? 0 : undefined,
          width: fluid ? '100%' : width,
          height: fluid ? '100%' : height,
          padding: 4,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: plain ? 'var(--radius-md)' : 'var(--radius-lg)',
          border:
            plain && !value
              ? `1px solid ${over || active ? 'var(--system-blue)' : 'transparent'}`
              : `1px ${value ? 'solid' : 'dashed'} ${
                  over ? 'var(--system-blue)' : active ? 'var(--system-blue)' : 'var(--separator-opaque)'
                }`,
          boxShadow: active ? 'var(--shadow-focus)' : 'none',
          background: over
            ? 'rgba(0, 122, 255, 0.10)'
            : plain
              ? 'var(--fill-quaternary)'
              : 'var(--bg-secondary)',
          cursor: 'pointer',
          overflow: 'hidden',
          transition: 'border-color var(--duration-fast) var(--ease-out)',
        }}
      >
        {value ? (
          <img
            src={photoUrl(value)}
            alt={label}
            style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
          />
        ) : (
          <div className="photo-empty">
            {hint ? <span className="photo-empty-hint">{hint}</span> : null}
            <div className="photo-empty-actions">
              <button
                type="button"
                className="photo-link"
                onClick={(e) => {
                  e.stopPropagation();
                  onPick();
                }}
              >
                ＋ 上传
              </button>
              <button
                type="button"
                className="photo-link"
                onClick={(e) => {
                  e.stopPropagation();
                  onPaste();
                }}
              >
                ＋ 粘贴
              </button>
            </div>
          </div>
        )}
      </div>
      {value ? (
        <button
          type="button"
          aria-label={`移除${label}`}
          className="photo-clear"
          onClick={onClear}
        >
          ✕
        </button>
      ) : null}
    </div>
  );
}
/** 下拉选择：触发器 + 苹果弹层菜单，单选/多选共用；点空白处或 Esc 收起 */
export function MenuSelect({
  value,
  options,
  onChange,
  multiple,
  placeholder = '请选择',
  ariaLabel,
  onAddCustom,
  customPlaceholder = '自定义…',
}: {
  value: string[];
  options: string[];
  onChange: (next: string[]) => void;
  multiple?: boolean;
  placeholder?: string;
  ariaLabel: string;
  /** 面板底部带一个自定义输入行；回车或点「添加」交给调用方处理 */
  onAddCustom?: (text: string) => void;
  customPlaceholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('click', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('click', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const text = value.filter(Boolean).join('、');

  return (
    <div className="menu-select" ref={boxRef}>
      <button
        type="button"
        className={`menu-trigger${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={text || placeholder}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`menu-value${text ? '' : ' is-empty'}`}>{text || placeholder}</span>
        <span className="menu-caret" aria-hidden="true">
          ⌄
        </span>
      </button>
      {open ? (
        <div
          className="menu-panel"
          role="listbox"
          aria-label={ariaLabel}
          aria-multiselectable={multiple ? true : undefined}
        >
          {options.map((o) => {
            const on = value.includes(o);
            return (
              <button
                key={o}
                type="button"
                role="option"
                aria-selected={on}
                className={`menu-option${on ? ' is-on' : ''}`}
                onClick={() => {
                  if (multiple) {
                    onChange(on ? value.filter((v) => v !== o) : [...value, o]);
                  } else {
                    onChange([o]);
                    setOpen(false);
                  }
                }}
              >
                <span className="menu-option-text">{o}</span>
                {on ? (
                  <span className="menu-check" aria-hidden="true">
                    ✓
                  </span>
                ) : null}
              </button>
            );
          })}
          {onAddCustom ? (
            <div className="menu-add">
              <input
                className="menu-add-input"
                placeholder={customPlaceholder}
                aria-label={customPlaceholder}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  const v = custom.trim();
                  if (!v) return;
                  onAddCustom(v);
                  setCustom('');
                }}
              />
              <button
                type="button"
                className="menu-add-btn"
                disabled={!custom.trim()}
                onClick={() => {
                  const v = custom.trim();
                  if (!v) return;
                  onAddCustom(v);
                  setCustom('');
                }}
              >
                添加
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 表格单元格里的「可选可填」输入（部位这类既有候选、又允许自己写）：
 * 输入框不挂原生 datalist（浏览器自带的三角会压住文字，项目里也禁用），
 * 下拉面板走 portal + position:fixed，左边与单元格齐平。
 */
export function ComboCell({
  value,
  options,
  onChange,
  placeholder,
  ariaLabel,
  inputClassName = 'cell-input',
  style,
  listSeparator,
  onPick,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel: string;
  inputClassName?: string;
  /** 表格里不传；表单/工具条上想压窄宽度时用（如天气框 128px） */
  style?: CSSProperties;
  /** 一格填多个（如「王建国、李伟」）：按这个分隔符切，只用最后一段做过滤 */
  listSeparator?: string;
  /** 选中候选后由调用方决定怎么落值（多值拼接时用，不传就是直接覆盖） */
  onPick?: (option: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<{
    left: number;
    width: number;
    top?: number;
    bottom?: number;
  } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = inputRef.current?.getBoundingClientRect();
      if (!r) return;
      /* 下面放不下就翻到上面：表单字段常贴着页面底部，往下弹会被视口切掉 */
      const below = window.innerHeight - r.bottom - 8;
      const up = below < 240;
      setRect({
        left: r.left,
        width: r.width,
        top: up ? undefined : r.bottom + 2,
        bottom: up ? window.innerHeight - r.top + 2 : undefined,
      });
    };
    place();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (boxRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    /* 滚动时跟着单元格走：聚焦输入框本身会触发一次滚动，直接关掉会让下拉「点不出来」 */
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  /* 打了字才按字面过滤（像自动补全）；当前值本身就是某个候选时，说明还没在搜，
   打开就把整份候选摆出来——短清单（天气、单位）不能只弹出自己那一条 */
  const kw = (listSeparator ? value.split(listSeparator).pop() ?? '' : value).trim();
  const typing = kw !== '' && !options.includes(kw);
  const shown = typing ? options.filter((o) => o.includes(kw)) : options;

  const pick = (o: string) => {
    if (onPick) onPick(o);
    else onChange(o);
    setOpen(false);
    inputRef.current?.focus();
  };

  return (
    <div className="loc-cell" ref={boxRef} style={style}>
      <input
        ref={inputRef}
        className={inputClassName}
        placeholder={placeholder}
        value={value}
        title={value || undefined}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onChange={(e) => onChange(e.target.value)}
        onClick={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
          }
        }}
      />
      <span className="loc-caret" aria-hidden="true">
        ⌄
      </span>
      {open && shown.length > 0
        ? createPortal(
            <div
              ref={panelRef}
              className="menu-panel loc-panel"
              role="listbox"
              aria-label={ariaLabel}
              style={{
                position: 'fixed',
                left: rect?.left ?? -9999,
                top: rect?.top ?? 'auto',
                bottom: rect?.bottom ?? 'auto',
                minWidth: rect?.width ?? 160,
                maxWidth: 300,
                right: 'auto',
              }}
            >
              {shown.map((o) => (
                <button
                  key={o}
                  type="button"
                  role="option"
                  aria-selected={o === value}
                  className={`menu-option${o === value ? ' is-on' : ''}`}
                  onClick={() => pick(o)}
                >
                  <span className="menu-option-text">{o}</span>
                  {o === value ? (
                    <span className="menu-check" aria-hidden="true">
                      ✓
                    </span>
                  ) : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}