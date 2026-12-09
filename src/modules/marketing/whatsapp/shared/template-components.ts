import { buildOfferComponents } from './offer-components'

// Send-time components for a wa_templates row (header media + body variables +
// offer/copy-code/carousel parts). Shared by the campaign worker and the Service
// Chain sender so a template goes out identically whichever way it is sent.

export type SendableTemplate = {
  body_text?:       string | null
  header_type?:     string | null
  header_media_id?: string | null
  buttons?:         Array<{ type: string; text?: string; value?: string }> | null
  lto_text?:        string | null
  carousel?:        any[] | null
}

// A template whose header is an image/video/document needs a stored Meta media id.
export function templateHasMediaHeader(t: SendableTemplate): boolean {
  return !!(t.header_type && t.header_type !== 'none' && t.header_type !== 'text')
}

/** The distinct {{n}} numbers of a body, in order. Meta takes exactly one parameter for each, however often it repeats. */
export function templateBodySlots(bodyText: string | null | undefined): number[] {
  const found = (bodyText ?? '').match(/\{\{\d+\}\}/g) ?? []
  return [...new Set(found.map((m) => parseInt(m.slice(2, -2), 10)))].sort((a, b) => a - b)
}

export function buildTemplateSendComponents(
  t: SendableTemplate,
  opts: {
    // Values by placeholder number: `var1` / `1` keys. {{1}} falls back to `fallbackName`; any other gap is an error.
    variables?:   Record<string, any> | null
    fallbackName?: string | null
    flowToken?:   string
  }
): any[] {
  const components: any[] = []
  const variables = opts.variables ?? {}

  if (templateHasMediaHeader(t) && t.header_media_id) {
    const mt = t.header_type as string
    components.push({ type: 'header', parameters: [{ type: mt, [mt]: { id: t.header_media_id } }] })
  }

  const slots = templateBodySlots(t.body_text)
  if (slots.length > 0) {
    const params = slots.map((n) => {
      const value = String(variables[`var${n}`] || variables[String(n)] || (n === 1 ? opts.fallbackName || 'Customer' : '')).trim()
      if (!value) throw new Error(`No value was given for {{${n}}} in this template`)
      return { type: 'text', text: value }
    })
    components.push({ type: 'body', parameters: params })
  }

  // Offer templates: expiry countdown + copy-code button, per-contact values.
  const { afterBody } = buildOfferComponents(
    { buttons: t.buttons, lto_text: t.lto_text, carousel: t.carousel },
    { couponCode: variables.coupon_code, expiresAt: variables.offer_expires_at, flowToken: opts.flowToken }
  )
  components.push(...afterBody)

  return components
}
