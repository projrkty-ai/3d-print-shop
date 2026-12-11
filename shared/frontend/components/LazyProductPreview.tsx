import { t } from '@app/i18n';
import { Component, lazy, Suspense, type ComponentProps, type ReactNode } from 'react';
import { ShapeIcon } from '@app/components/ShapeIcon';
import { logPreviewError } from '@app/utils/previewLogging';

// three.js is large; load it only on pages that show a 3D preview.
const ProductPreview = lazy(() => import('@app/components/ProductPreview').then((m) => ({ default: m.ProductPreview })));

type Props = ComponentProps<typeof ProductPreview>;

/** Keeps the page usable when the preview cannot be drawn, e.g. in browsers without WebGL. */
class PreviewBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    logPreviewError(error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function PreviewUnavailable({ shape, color, caption, className }: Props) {
  return (
    <div className={`preview preview--unavailable ${className ?? ''}`}>
      <ShapeIcon shape={shape} color={color} />
      {caption && <p className="preview__caption">{caption}</p>}
      <p className="preview__status" role="status">{t("The 3D preview can’t be shown in this browser. Everything else on this page still works.")}</p>
    </div>
  );
}

export function LazyProductPreview(props: Props) {
  return (
    <PreviewBoundary fallback={<PreviewUnavailable {...props} />}>
      <Suspense fallback={<div className={`preview preview--loading ${props.className ?? ''}`}>{t("Loading 3D preview…")}</div>}>
        <ProductPreview {...props} />
      </Suspense>
    </PreviewBoundary>
  );
}
