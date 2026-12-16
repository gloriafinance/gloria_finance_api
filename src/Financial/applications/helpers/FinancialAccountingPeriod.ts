export type FinancialAccountingPeriod = {
  year: number
  month: number
}

export function resolveAccountingPeriod(
  date: Date,
  recurringCompetence?: string
): FinancialAccountingPeriod {
  if (recurringCompetence) {
    const competenceDate = new Date(`${recurringCompetence}-01T00:00:00.000Z`)

    if (!Number.isNaN(competenceDate.getTime())) {
      return {
        year: competenceDate.getUTCFullYear(),
        month: competenceDate.getUTCMonth() + 1,
      }
    }
  }

  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
  }
}
