// The one page header. "standard" opens an index or record page; "compact" is
// the single sticky bar of a workbench route, where the working area needs
// the height. Neither has an eyebrow: the H1 is the name of the place.
import { Children, type ReactNode, type Ref } from "react";
import { cx } from "./cx";

interface PageHeaderProps {
  title: ReactNode;
  // Full text for the tooltip of a compact title that may be cut short.
  titleText?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  headingId?: string;
  variant?: "standard" | "compact";
  // Parent crumbs first, the current page last. Shown only on a child page
  // of a navigation destination.
  breadcrumb?: ReactNode[];
  purpose?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  // Compact only: the link back to the parent destination.
  back?: ReactNode;
  // Compact only: the inline process stepper.
  stepper?: ReactNode;
  className?: string;
}

function Breadcrumb({ items }: { items: ReactNode[] }) {
  const crumbs = Children.toArray(items);
  return (
    <nav aria-label="Breadcrumb" className="signal-page-header__breadcrumb">
      <ol>
        {crumbs.map((crumb, index) => (
          <li key={index} aria-current={index === crumbs.length - 1 ? "page" : undefined}>
            {index > 0 && <span aria-hidden="true">/</span>}
            {crumb}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function PageHeader({
  title,
  titleText,
  headingRef,
  headingId,
  variant = "standard",
  breadcrumb,
  purpose,
  meta,
  actions,
  back,
  stepper,
  className,
}: PageHeaderProps) {
  if (variant === "compact") {
    return (
      <header className={cx("signal-page-header signal-page-header--compact", className)}>
        {back && <div className="signal-page-header__back">{back}</div>}
        <div className="signal-page-header__identity">
          <h1 ref={headingRef} id={headingId} tabIndex={-1} title={titleText}>{title}</h1>
          {meta && <div className="signal-page-header__meta">{meta}</div>}
        </div>
        {stepper && <div className="signal-page-header__stepper">{stepper}</div>}
        {actions && <div className="signal-page-header__actions signal-control-cluster">{actions}</div>}
      </header>
    );
  }
  return (
    <header className={cx("signal-page-header", className)}>
      <div className="signal-page-header__identity">
        {breadcrumb && breadcrumb.length > 0 && <Breadcrumb items={breadcrumb} />}
        <h1 ref={headingRef} id={headingId} tabIndex={-1}>{title}</h1>
        {purpose && <div className="signal-page-header__purpose">{purpose}</div>}
        {meta && <div className="signal-page-header__meta">{meta}</div>}
      </div>
      {actions && <div className="signal-page-header__actions signal-control-cluster">{actions}</div>}
    </header>
  );
}
