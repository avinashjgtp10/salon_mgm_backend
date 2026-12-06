import pool from '../../../../config/database'
import { WATemplate, CreateTemplateBody } from './templates.types'

export const templatesRepository = {

  async findAll(salonId: string): Promise<WATemplate[]> {
    const { rows } = await pool.query(
      `SELECT * FROM wa_templates 
       WHERE salon_id = $1 
       ORDER BY is_favorite DESC, created_at DESC`,
      [salonId]
    )
    return rows
  },

  async findById(id: string, salonId: string): Promise<WATemplate | null> {
    const { rows } = await pool.query(
      `SELECT * FROM wa_templates WHERE id = $1 AND salon_id = $2`,
      [id, salonId]
    )
    return rows[0] || null
  },

  async create(
    salonId: string,
    body: CreateTemplateBody & {
      meta_template_id?: string | null
      header_media_id?:  string | null
      status?:           string
    }
  ): Promise<WATemplate> {
    const { rows } = await pool.query(`
      INSERT INTO wa_templates
        (salon_id, name, category, language, header_type, header_text,
         body_text, footer_text, buttons, meta_template_id, header_media_id, status, is_favorite)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12, FALSE)
      RETURNING *
    `, [
      salonId,
      body.name,
      body.category,
      body.language,
      body.header_type,
      body.header_text      ?? null,
      body.body_text,
      body.footer_text      ?? null,
      JSON.stringify(body.buttons ?? []),
      body.meta_template_id ?? null,
      body.header_media_id  ?? null,
      body.status           ?? 'PENDING',
    ])
    const created: WATemplate = rows[0]

    // lto_text lives in its own column (Migration/add_wa_template_lto.sql). It is
    // written in a SEPARATE statement, and only when an offer badge was actually
    // asked for, so every ordinary template keeps working on a database that
    // has not had that migration run yet.
    if (body.lto_text) {
      await pool.query(`UPDATE wa_templates SET lto_text = $1 WHERE id = $2`, [body.lto_text, created.id])
      created.lto_text = body.lto_text
    }
    return created
  },

  // carousel column comes from Migration/add_wa_templates_carousel.sql
  async hasCarouselColumn(): Promise<boolean> {
    const { rows } = await pool.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'wa_templates' AND column_name = 'carousel' LIMIT 1`
    )
    return rows.length > 0
  },

  async setCarousel(id: string, cards: unknown[]): Promise<void> {
    await pool.query(`UPDATE wa_templates SET carousel = $1::jsonb WHERE id = $2`, [JSON.stringify(cards), id])
  },

  async updateStatus(
    id:               string,
    status:           string,
    metaTemplateId?:  string | null,
    rejectionReason?: string | null
  ): Promise<WATemplate> {
    const { rows } = await pool.query(`
      UPDATE wa_templates SET
        status           = $2::text,
        meta_template_id = COALESCE($3, meta_template_id),
        rejection_reason = $4,
        approved_at      = CASE WHEN $2::text = 'APPROVED' THEN NOW() ELSE approved_at END,
        updated_at       = NOW()
      WHERE id = $1
      RETURNING *
    `, [id, status, metaTemplateId ?? null, rejectionReason ?? null])
    return rows[0]
  },

  // Carousel cards keep their image media id inside the carousel JSON; this stores the refreshed list (same cards, new ids).
  async updateCarousel(id: string, salonId: string, carousel: unknown[]): Promise<void> {
    await pool.query(
      `UPDATE wa_templates SET carousel = $1::jsonb, updated_at = NOW() WHERE id = $2 AND salon_id = $3`,
      [JSON.stringify(carousel), id, salonId]
    )
  },

  async updateMediaId(id: string, salonId: string, mediaId: string): Promise<WATemplate | null> {
    const { rows } = await pool.query(
      `UPDATE wa_templates
       SET header_media_id = $1, updated_at = NOW()
       WHERE id = $2 AND salon_id = $3
       RETURNING *`,
      [mediaId, id, salonId]
    )
    return rows[0] || null
  },

  // ── Favorite toggle ────────────────────────────────────────────────────────
  async toggleFavorite(id: string, salonId: string): Promise<WATemplate | null> {
    const { rows } = await pool.query(
      `UPDATE wa_templates
       SET is_favorite = NOT is_favorite, updated_at = NOW()
       WHERE id = $1 AND salon_id = $2
       RETURNING *`,
      [id, salonId]
    )
    return rows[0] || null
  },

  // ── Delete — checks FK constraint first ───────────────────────────────────
  async delete(id: string, salonId: string): Promise<{
    deleted:       boolean
    reason?:       string
    campaignCount?: number
    chainName?:     string
  }> {
    // Campaigns that still have messages to send need the template; finished ones don't.
    const { rows: [usage] } = await pool.query(
      `SELECT COUNT(*) AS count FROM wa_campaigns WHERE template_id = $1 AND status IN ('SENDING','RUNNING','SCHEDULED','PAUSED')`,
      [id]
    )
    const campaignCount = parseInt(usage.count) || 0

    if (campaignCount > 0) {
      return { deleted: false, reason: 'IN_USE', campaignCount }
    }

    try {
      const { rows: [chain] } = await pool.query(
        `SELECT ch.name FROM service_chain_steps s JOIN service_chains ch ON ch.id = s.chain_id AND ch.deleted_at IS NULL
         WHERE s.template_id = $1 AND ch.salon_id = $2 LIMIT 1`,
        [id, salonId]
      )
      if (chain) return { deleted: false, reason: 'IN_CHAIN', chainName: chain.name }
    } catch (err: any) {
      if (err?.code !== '42P01') throw err // service chain tables not created on this database
    }

    try {
      const result = await pool.query(
        `DELETE FROM wa_templates WHERE id = $1 AND salon_id = $2`,
        [id, salonId]
      )
      return { deleted: (result.rowCount ?? 0) > 0 }
    } catch (err: any) {
      // wa_campaigns.template_id is still NOT NULL, so past campaigns block the delete until the migration is run.
      if (err?.code === '23502' || err?.code === '23503') return { deleted: false, reason: 'HAS_HISTORY' }
      throw err
    }
  },

  // Another saved copy of the same Meta template, or an automatic message that sends it by name.
  async isMetaTemplateStillUsed(salonId: string, metaTemplateId: string, name: string): Promise<boolean> {
    const { rows } = await pool.query(
      `SELECT 1 FROM wa_templates WHERE meta_template_id = $1
       UNION ALL
       SELECT 1 FROM wa_automation_templates WHERE template_name = $3 AND (salon_id = $2 OR salon_id IS NULL)
       LIMIT 1`,
      [metaTemplateId, salonId, name]
    )
    return rows.length > 0
  },

  // Meta paused, disabled or re-approved a template (webhook).
  async applyMetaStatus(metaTemplateId: string, status: string, reason: string | null): Promise<void> {
    await pool.query(
      `UPDATE wa_templates SET status = $2, rejection_reason = $3, updated_at = NOW()
       WHERE meta_template_id = $1 AND status <> 'DRAFT'`,
      [metaTemplateId, status, reason]
    )
  },
}