import { useId, type ReactNode } from "react";

interface MenuProps {
  trigger: ReactNode;
  title: string;
  className?: string;
  children: ReactNode;
}

/** Button with a native popover: closes on Escape or an outside click and returns focus. */
export function Menu({ trigger, title, className = "", children }: MenuProps) {
  const id = useId();
  return (
    <>
      <button type="button" className={`pill-btn menu-trigger ${className}`} popoverTarget={id} title={title}>
        {trigger}
      </button>
      <div id={id} popover="auto" className="menu" role="group" aria-label={title}>
        {children}
      </div>
    </>
  );
}

interface MenuSwitchProps {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

export function MenuSwitch({ label, hint, checked, disabled, onChange }: MenuSwitchProps) {
  return (
    <label className="menu-switch">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}
