// Brand lockup from the SVG assets in frontend/public: logo mark + wordmark.
// Both theme variants are rendered; CSS picks the visible one per data-theme.
export default function Brand() {
  return (
    <div className="brand">
      <img className="brand-logo visible-light" src="/markdoc-logo-light.svg" alt="" aria-hidden="true" />
      <img className="brand-logo visible-dark" src="/markdoc-logo-dark.svg" alt="" aria-hidden="true" />
      <img className="brand-wordmark visible-light" src="/markdoc-branding-light.svg" alt="MarkDoc" />
      <img className="brand-wordmark visible-dark" src="/markdoc-branding-dark.svg" alt="MarkDoc" />
    </div>
  )
}
