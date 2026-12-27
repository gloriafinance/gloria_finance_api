import { normalizeTelegramLinkReplyLocale } from "./TelegramLinkReply.localization"
import type { TelegramAction, TelegramStep } from "../types/TelegramFlow.type"
import type {
  GloriaAssistanceExpenseResponse,
  GloriaAssistancePurchaseResponse,
} from "../services/GloriaAssistance.client"

const catalogs = {
  "pt-BR": {
    incomeAccount: "Em qual conta você recebeu o dinheiro?",
    incomeAmount:
      "Qual foi o valor recebido? Use vírgula para os centavos, por exemplo 150,50.",
    incomeDateChoice: "Quando você recebeu o dinheiro?",
    incomeDate: "Informe a data em DD/MM/AAAA.",
    incomeToday: "Hoje",
    incomeOtherDate: "Outra data",
    incomeFiles:
      "Envie uma imagem JPEG ou PNG do comprovante do recebimento, de até 5 MB.",
    incomeDescription: "Por que você recebeu esse dinheiro?",
    incomeAmountInvalid:
      "Informe um valor positivo com até dois decimais, sem separador de milhares.",
    incomeDateInvalid: "Informe uma data válida, igual ou anterior a hoje.",
    incomeTimezoneInvalid:
      "A configuração de fuso horário da igreja é inválida. Informe isso ao suporte.",
    incomeDescriptionInvalid: "Escreva um motivo com 3 a 160 caracteres.",
    incomeCashAttachment:
      "Para recebimentos em dinheiro, envie apenas os dados solicitados.",
    incomeComplete:
      "Recebemos os dados. O registro da receita está em processamento.",
    incomePrompt: "Selecione o conceito financeiro da receita.",
    incomeRegistered: "✅ Receita registrada",
    incomeFailure: {
      document:
        "Dados ou comprovante inválidos. Não foi possível registrar a receita.",
      authorization: "Você não tem autorização para registrar a receita.",
      catalog: "Conta ou conceito de receita indisponível.",
      period: "Período financeiro fechado ou indisponível.",
      conflict: "A receita conflita com um registro existente.",
      technical:
        "Não foi possível confirmar a receita. Consulte o Glória Finance.",
    },
    welcome: "Selecione a operação desejada.",
    help: "Selecione uma operação no menu. Para compras, escreva para que foi a compra e envie as fotos. Para despesas, descreva a finalidade e envie uma imagem do comprovante. Depois, pressione Finalizar.",
    forbidden: "Você não tem permissão para realizar esta operação.",
    cancelled: "Operação cancelada.",
    expired: "Esta opção expirou. Selecione uma operação no menu.",
    empty: "Não há opções ativas disponíveis para esta etapa.",
    cost: "Selecione o centro de custo:",
    account: "Selecione a conta de disponibilidade:",
    concept: "Selecione o conceito financeiro:",
    description:
      "Para que foi a compra? Escreva em poucas palavras. Exemplos: «Compra de produtos para organizar um culto especial» ou «Compra realizada para uma venda».",
    expenseDescription:
      "Qual foi a finalidade da despesa? Descreva brevemente. Por exemplo: combustível, manutenção ou ajuda ministerial.",
    descriptionInvalid:
      "A descrição deve ter entre 3 e 160 caracteres e não pode ser um comando ou uma opção do menu. Exemplo: «Compra de produtos para um culto especial».",
    files:
      "Envie as fotos JPEG ou PNG da fatura (até 10 arquivos de 5 MB, 20 MB no total). Aguarde a confirmação de cada envio antes de finalizar.",
    expenseFiles:
      "Envie uma imagem JPEG ou PNG do comprovante de pagamento, de até 5 MB. Depois, pressione Finalizar.",
    count: "Arquivos recebidos:",
    invalid:
      "Arquivo não aceito ou já recebido. Envie JPEG ou PNG, até 5 MB por arquivo.",
    finish: "✅ Processar",
    cancel: "❌ Cancelar",
    previous: "‹ Anterior",
    next: "Próximo ›",
    queued:
      "Solicitação enviada para processamento. Nenhum lançamento foi registrado ainda.",
    failed:
      "Não foi possível preparar a operação após novas tentativas. Nenhum lançamento foi registrado. Entre em contato com o suporte.",
    failureDocument:
      "❌ Não foi possível processar a compra.\n\nNão foi possível interpretar corretamente o documento enviado.\n\nNenhum lançamento financeiro foi registrado.",
    failureUnavailable:
      "❌ Não foi possível processar a compra.\n\nO serviço de processamento está temporariamente indisponível.\n\nNenhum lançamento financeiro foi registrado.",
    failureTimeout:
      "❌ Não foi possível processar a compra.\n\nO tempo de espera para processar o documento foi excedido.\n\nNenhum lançamento financeiro foi registrado.",
    failureInternal:
      "❌ Não foi possível processar a compra.\n\nOcorreu um erro interno durante o processamento.\n\nNenhum lançamento financeiro foi registrado.",
    failureDocumentExpense:
      "❌ Não foi possível processar o gasto.\n\nNão foi possível interpretar corretamente o documento enviado.\n\nNenhum lançamento financeiro foi registrado.",
    failureUnavailableExpense:
      "❌ Não foi possível processar o gasto.\n\nO serviço de processamento está temporariamente indisponível.\n\nNenhum lançamento financeiro foi registrado.",
    failureTimeoutExpense:
      "❌ Não foi possível processar o gasto.\n\nO tempo de espera para processar o documento foi excedido.\n\nNenhum lançamento financeiro foi registrado.",
    failureInternalExpense:
      "❌ Não foi possível processar o gasto.\n\nOcorreu um erro interno durante o processamento.\n\nNenhum lançamento financeiro foi registrado.",
    reference: "Referência:",
    generated:
      "Dados preparados pelo Glória Assistance. Nenhum lançamento foi registrado ainda.",
    rejected:
      "Não foi possível preparar a operação: a autorização ou os dados selecionados não estão mais disponíveis.",
    notAvailable: "Esta operação ainda não está disponível no assistente.",
    unsupportedRegion:
      "Por enquanto esta operação só está disponível para igrejas no Brasil e na Venezuela.",
    noConcepts:
      "Não há conceitos financeiros de compra ativos nesta igreja. Configure-os no Glória Finance antes de registrar a compra.",
    noConceptsExpense:
      "Não há conceitos financeiros de gasto ativos nesta igreja. Configure-os no Glória Finance antes de registrar o gasto.",
    resultValid: "✅ Fatura processada com sucesso",
    resultInvalid: "❌ A fatura não é válida",
    resultIncomplete: "⚠️ Faltam dados na fatura",
    resultReview: "⚠️ A fatura precisa de revisão",
    resultValidExpense: "✅ Comprovante de gasto processado com sucesso",
    resultInvalidExpense: "❌ O comprovante de gasto não é válido",
    resultIncompleteExpense: "⚠️ Faltam dados no comprovante de gasto",
    resultReviewExpense: "⚠️ O comprovante de gasto precisa de revisão",
    resultTotal: "Total:",
    resultDate: "Data:",
    resultAmount: "Valor:",
    resultItems: "Itens:",
    resultIssues: "Ocorrências:",
    resultNoPurchase: "Não foi possível extrair uma compra.",
    resultNoExpense: "Não foi possível extrair um gasto.",
    resultConcept: "Conceito:",
    resultConceptUndefined: "não identificado",
    resultConceptError: "erro na classificação",
    resultConceptNotEvaluated: "não avaliado",
    purchaseProcessed: "Compra processada com sucesso",
    expenseProcessed: "✅ Comprovante de gasto processado",
    documentAmount: "Valor documental:",
    date: "Data:",
    products: "Produtos:",
    manualConceptPrompt:
      "Não foi possível identificar automaticamente o conceito financeiro. Selecione o conceito correspondente.",
    manualConceptPromptExpense:
      "Selecione o conceito financeiro correspondente.",
    conceptSelected: (concept: string) =>
      `Conceito financeiro selecionado: ${concept}. A continuação do registro foi enviada para processamento.`,
    registrationDocument:
      "Não foi possível registrar a compra porque o documento contém dados inválidos.",
    registrationAuthorization:
      "Não foi possível registrar a compra porque sua autorização ou identidade não está mais válida.",
    registrationCatalog:
      "Não foi possível registrar a compra porque a configuração financeira selecionada não está mais disponível.",
    registrationPeriod:
      "Não foi possível registrar a compra porque o período financeiro está fechado ou indisponível.",
    registrationConflict:
      "Não foi possível registrar a compra porque a operação já possui dados diferentes registrados.",
    registrationTechnical:
      "Não foi possível confirmar o registro da compra. Verifique o lançamento no Glória Finance ou contate o suporte.",
    expenseRegistrationDocument:
      "Não foi possível registrar o gasto porque o documento contém dados inválidos.",
    expenseRegistrationAuthorization:
      "Não foi possível registrar o gasto porque sua autorização ou identidade não está mais válida.",
    expenseRegistrationCatalog:
      "Não foi possível registrar o gasto porque a configuração financeira selecionada não está mais disponível.",
    expenseRegistrationPeriod:
      "Não foi possível registrar o gasto porque o período financeiro está fechado ou indisponível.",
    expenseRegistrationConflict:
      "Não foi possível registrar o gasto porque a operação já possui dados diferentes registrados.",
    expenseRegistrationTechnical:
      "Não foi possível confirmar o registro do gasto. Verifique o lançamento no Glória Finance ou contate o suporte.",
    registered: "✅ Compra registrada com sucesso",
    expenseRegistered: "✅ Gasto registrado com sucesso",
    registeredDate: "Data da compra:",
    registeredExpenseDate: "Data:",
    registeredAmount: "Valor:",
    registeredExpenseAmount: "Valor:",
    registeredExpenseConcept: "Conceito:",
    registeredExpenseCostCenter: "Centro de custo:",
    registeredExpenseAccount: "Conta:",
    registeredConcept: "Conceito financeiro:",
    registeredCostCenter: "Centro de custo:",
    registeredAccount: "Conta de disponibilidade:",
  },
  es: {
    incomeAccount: "¿En qué cuenta recibiste el dinero?",
    incomeAmount:
      "¿Cuál fue el importe recibido? Usa una coma para los centavos, por ejemplo 150,50.",
    incomeDateChoice: "¿Cuándo recibiste el dinero?",
    incomeDate: "Escribe la fecha en formato DD/MM/AAAA.",
    incomeToday: "Hoy",
    incomeOtherDate: "Otra fecha",
    incomeFiles:
      "Envía una imagen JPEG o PNG del comprobante de recepción, de hasta 5 MB.",
    incomeDescription: "¿Por qué recibiste ese dinero?",
    incomeAmountInvalid:
      "Escribe un importe positivo con hasta dos decimales, sin separador de miles.",
    incomeDateInvalid: "Escribe una fecha válida, igual o anterior a hoy.",
    incomeTimezoneInvalid:
      "La configuración de zona horaria de la iglesia no es válida. Informa al soporte.",
    incomeDescriptionInvalid: "Escribe un motivo de 3 a 160 caracteres.",
    incomeCashAttachment:
      "Para ingresos en efectivo, envía solo los datos solicitados.",
    incomeComplete:
      "Recibimos los datos. El registro del ingreso está en proceso.",
    incomePrompt: "Selecciona el concepto financiero del ingreso.",
    incomeRegistered: "✅ Ingreso registrado",
    incomeFailure: {
      document:
        "Datos o comprobante inválidos. No se pudo registrar el ingreso.",
      authorization: "No tienes autorización para registrar el ingreso.",
      catalog: "Cuenta o concepto de ingreso no disponible.",
      period: "Período financiero cerrado o no disponible.",
      conflict: "El ingreso entra en conflicto con un registro existente.",
      technical: "No se pudo confirmar el ingreso. Consulta Glória Finance.",
    },
    welcome: "Selecciona la operación deseada.",
    help: "Selecciona una operación en el menú. Para compras, escribe para qué fue la compra y envía las fotos. Para gastos, describe su finalidad y envía una imagen del comprobante. Después, presiona Finalizar.",
    forbidden: "No tienes permiso para realizar esta operación.",
    cancelled: "Operación cancelada.",
    expired: "Esta opción expiró. Selecciona una operación en el menú.",
    empty: "No hay opciones activas disponibles para este paso.",
    cost: "Selecciona el centro de costo:",
    account: "Selecciona la cuenta de disponibilidad:",
    concept: "Selecciona el concepto financiero:",
    description:
      "¿Para qué fue la compra? Escríbelo en pocas palabras. Ejemplos: «Compra de productos para organizar un culto especial» o «Compra realizada para una venta».",
    expenseDescription:
      "¿Para qué fue el gasto? Describe brevemente su finalidad. Por ejemplo: combustible, mantenimiento o ayuda ministerial.",
    descriptionInvalid:
      "La descripción debe tener entre 3 y 160 caracteres y no puede ser un comando ni una opción del menú. Ejemplo: «Compra de productos para un culto especial».",
    files:
      "Envía fotos JPEG o PNG de la factura (hasta 10 archivos de 5 MB, 20 MB en total). Espera la confirmación de cada envío antes de finalizar.",
    expenseFiles:
      "Envía una imagen JPEG o PNG del comprobante de pago, de hasta 5 MB. Después, presiona Finalizar.",
    count: "Archivos recibidos:",
    invalid:
      "Archivo no admitido o ya recibido. Envía JPEG o PNG, hasta 5 MB por archivo.",
    finish: "✅ Process",
    cancel: "❌ Cancelar",
    previous: "‹ Anterior",
    next: "Siguiente ›",
    queued:
      "Solicitud enviada para procesamiento. Todavía no se ha registrado ningún movimiento.",
    failed:
      "No se pudo preparar la operación después de varios intentos. No se registró ningún movimiento. Contacta con soporte.",
    failureDocument:
      "❌ No se pudo procesar la compra.\n\nNo fue posible interpretar correctamente el documento enviado.\n\nNo se registró ningún movimiento.",
    failureUnavailable:
      "❌ No se pudo procesar la compra.\n\nEl servicio de procesamiento no está disponible temporalmente.\n\nNo se registró ningún movimiento.",
    failureTimeout:
      "❌ No se pudo procesar la compra.\n\nSe agotó el tiempo de espera para procesar el documento.\n\nNo se registró ningún movimiento.",
    failureInternal:
      "❌ No se pudo procesar la compra.\n\nOcurrió un error interno durante el procesamiento.\n\nNo se registró ningún movimiento.",
    failureDocumentExpense:
      "❌ No se pudo procesar el gasto.\n\nNo fue posible interpretar correctamente el documento enviado.\n\nNo se registró ningún movimiento.",
    failureUnavailableExpense:
      "❌ No se pudo procesar el gasto.\n\nEl servicio de procesamiento no está disponible temporalmente.\n\nNo se registró ningún movimiento.",
    failureTimeoutExpense:
      "❌ No se pudo procesar el gasto.\n\nSe agotó el tiempo de espera para procesar el documento.\n\nNo se registró ningún movimiento.",
    failureInternalExpense:
      "❌ No se pudo procesar el gasto.\n\nOcurrió un error interno durante el procesamiento.\n\nNo se registró ningún movimiento.",
    reference: "Referencia:",
    generated:
      "Glória Assistance preparó los datos. Todavía no se ha registrado ningún movimiento.",
    rejected:
      "No se pudo preparar la operación: el permiso o los datos seleccionados ya no están disponibles.",
    notAvailable: "Esta operación todavía no está disponible en el asistente.",
    unsupportedRegion:
      "Por ahora esta operación solo está disponible para iglesias en Brasil y Venezuela.",
    noConcepts:
      "No hay conceptos financieros de compra activos en esta iglesia. Configúralos en Glória Finance antes de registrar la compra.",
    noConceptsExpense:
      "No hay conceptos financieros de gasto activos en esta iglesia. Configúralos en Glória Finance antes de registrar el gasto.",
    resultValid: "✅ Factura procesada correctamente",
    resultInvalid: "❌ La factura no es válida",
    resultIncomplete: "⚠️ Faltan datos en la factura",
    resultReview: "⚠️ La factura requiere revisión",
    resultValidExpense: "✅ Comprobante de gasto procesado correctamente",
    resultInvalidExpense: "❌ El comprobante de gasto no es válido",
    resultIncompleteExpense: "⚠️ Faltan datos en el comprobante de gasto",
    resultReviewExpense: "⚠️ El comprobante de gasto requiere revisión",
    resultTotal: "Total:",
    resultDate: "Fecha:",
    resultAmount: "Importe:",
    resultItems: "Ítems:",
    resultIssues: "Incidencias:",
    resultNoPurchase: "No se pudo extraer una compra.",
    resultNoExpense: "No se pudo extraer un gasto.",
    resultConcept: "Concepto:",
    resultConceptUndefined: "no identificado",
    resultConceptError: "error de clasificación",
    resultConceptNotEvaluated: "no evaluado",
    purchaseProcessed: "Compra procesada correctamente",
    expenseProcessed: "✅ Comprobante de gasto procesado",
    documentAmount: "Importe documental:",
    date: "Fecha:",
    products: "Productos:",
    manualConceptPrompt:
      "No pude identificar automáticamente el concepto financiero. Selecciona el concepto correspondiente.",
    manualConceptPromptExpense:
      "Selecciona el concepto financiero correspondiente.",
    conceptSelected: (concept: string) =>
      `Concepto financiero seleccionado: ${concept}. La continuación del registro fue enviada para procesamiento.`,
    registrationDocument:
      "No se pudo registrar la compra porque el documento contiene datos inválidos.",
    registrationAuthorization:
      "No se pudo registrar la compra porque tu autorización o identidad ya no es válida.",
    registrationCatalog:
      "No se pudo registrar la compra porque la configuración financiera seleccionada ya no está disponible.",
    registrationPeriod:
      "No se pudo registrar la compra porque el período financiero está cerrado o no está disponible.",
    registrationConflict:
      "No se pudo registrar la compra porque la operación ya tiene datos diferentes registrados.",
    registrationTechnical:
      "No se pudo confirmar el registro de la compra. Verifica el movimiento en Glória Finance o contacta con soporte.",
    expenseRegistrationDocument:
      "No se pudo registrar el gasto porque el documento contiene datos inválidos.",
    expenseRegistrationAuthorization:
      "No se pudo registrar el gasto porque tu autorización o identidad ya no es válida.",
    expenseRegistrationCatalog:
      "No se pudo registrar el gasto porque la configuración financiera seleccionada ya no está disponible.",
    expenseRegistrationPeriod:
      "No se pudo registrar el gasto porque el período financiero está cerrado o no está disponible.",
    expenseRegistrationConflict:
      "No se pudo registrar el gasto porque la operación ya tiene datos diferentes registrados.",
    expenseRegistrationTechnical:
      "No se pudo confirmar el registro del gasto. Verifica el movimiento en Glória Finance o contacta con soporte.",
    registered: "✅ Compra registrada correctamente",
    expenseRegistered: "✅ Gasto registrado correctamente",
    registeredDate: "Fecha de compra:",
    registeredExpenseDate: "Fecha:",
    registeredAmount: "Valor:",
    registeredExpenseAmount: "Importe:",
    registeredExpenseConcept: "Concepto:",
    registeredExpenseCostCenter: "Centro de costo:",
    registeredExpenseAccount: "Cuenta:",
    registeredConcept: "Concepto financiero:",
    registeredCostCenter: "Centro de costo:",
    registeredAccount: "Cuenta de disponibilidad:",
  },
  en: {
    incomeAccount: "Which account received the money?",
    incomeAmount:
      "How much did you receive? Use a decimal point for cents, for example 150.50.",
    incomeDateChoice: "When did you receive the money?",
    incomeDate: "Enter the date in MM/DD/YYYY format.",
    incomeToday: "Today",
    incomeOtherDate: "Another date",
    incomeFiles: "Send one JPEG or PNG image of the receipt, up to 5 MB.",
    incomeDescription: "Why did you receive the money?",
    incomeAmountInvalid:
      "Enter a positive amount with up to two decimal places and no thousands separator.",
    incomeDateInvalid: "Enter a valid date on or before today.",
    incomeTimezoneInvalid:
      "The church time zone configuration is invalid. Please contact support.",
    incomeDescriptionInvalid: "Enter a reason between 3 and 160 characters.",
    incomeCashAttachment: "For cash receipts, send only the requested details.",
    incomeComplete: "Income details received. Processing is pending.",
    incomePrompt: "Select the financial concept for this income.",
    incomeRegistered: "✅ Income recorded",
    incomeFailure: {
      document: "Invalid details or receipt. Income could not be recorded.",
      authorization: "You are not authorized to record income.",
      catalog: "Income account or concept unavailable.",
      period: "Financial period closed or unavailable.",
      conflict: "Income conflicts with an existing record.",
      technical: "Income could not be confirmed. Check Glória Finance.",
    },
    welcome: "Select an operation.",
    help: "Select an operation from the menu. For purchases, write what the purchase was for and send the photos. For expenses, describe its purpose and send one receipt image. Then press Finish.",
    forbidden: "You are not authorized to perform this operation.",
    cancelled: "Operation cancelled.",
    expired: "This option expired. Select an operation from the menu.",
    empty: "No active options are available for this step.",
    cost: "Select the cost center:",
    account: "Select the availability account:",
    concept: "Select the financial concept:",
    description:
      "What was the purchase for? Write it in a few words. Examples: “Purchase of supplies for a special service” or “Purchase made for a sale”.",
    expenseDescription:
      "What was the expense for? Briefly describe its purpose. For example: fuel, maintenance or ministry assistance.",
    descriptionInvalid:
      "The description must be between 3 and 160 characters and cannot be a command or a menu option. Example: “Purchase of supplies for a special service”.",
    files:
      "Send JPEG or PNG photos of the invoice (up to 10 files, 5 MB each, 20 MB total). Wait for each upload acknowledgement before finishing.",
    expenseFiles:
      "Send one JPEG or PNG image of the payment receipt, up to 5 MB. Then press Finish.",
    count: "Files received:",
    invalid:
      "Unsupported or duplicate file. Send JPEG or PNG, up to 5 MB each.",
    finish: "✅ Finish",
    cancel: "❌ Cancel",
    previous: "‹ Previous",
    next: "Next ›",
    queued:
      "Request queued for processing. No financial entry has been recorded yet.",
    failed:
      "The operation could not be prepared after retries. No financial entry was recorded. Contact support.",
    failureDocument:
      "❌ The purchase could not be processed.\n\nThe submitted document could not be interpreted correctly.\n\nNo financial entry was recorded.",
    failureUnavailable:
      "❌ The purchase could not be processed.\n\nThe processing service is temporarily unavailable.\n\nNo financial entry was recorded.",
    failureTimeout:
      "❌ The purchase could not be processed.\n\nThe document processing timed out.\n\nNo financial entry was recorded.",
    failureInternal:
      "❌ The purchase could not be processed.\n\nAn internal processing error occurred.\n\nNo financial entry was recorded.",
    failureDocumentExpense:
      "❌ The expense could not be processed.\n\nThe submitted document could not be interpreted correctly.\n\nNo financial entry was recorded.",
    failureUnavailableExpense:
      "❌ The expense could not be processed.\n\nThe processing service is temporarily unavailable.\n\nNo financial entry was recorded.",
    failureTimeoutExpense:
      "❌ The expense could not be processed.\n\nThe document processing timed out.\n\nNo financial entry was recorded.",
    failureInternalExpense:
      "❌ The expense could not be processed.\n\nAn internal processing error occurred.\n\nNo financial entry was recorded.",
    reference: "Reference:",
    generated:
      "Glória Assistance prepared the data. No financial entry has been recorded yet.",
    rejected:
      "The operation could not be prepared: authorization or selected data is no longer available.",
    notAvailable: "This operation is not available in the assistant yet.",
    unsupportedRegion:
      "For now this operation is only available for churches in Brazil and Venezuela.",
    noConcepts:
      "There are no active purchase financial concepts for this church. Configure them in Glória Finance before recording the purchase.",
    noConceptsExpense:
      "There are no active expense financial concepts for this church. Configure them in Glória Finance before recording the expense.",
    resultValid: "✅ Invoice processed successfully",
    resultInvalid: "❌ The invoice is not valid",
    resultIncomplete: "⚠️ The invoice is missing data",
    resultReview: "⚠️ The invoice needs review",
    resultValidExpense: "✅ Expense receipt processed successfully",
    resultInvalidExpense: "❌ The expense receipt is not valid",
    resultIncompleteExpense: "⚠️ The expense receipt is missing data",
    resultReviewExpense: "⚠️ The expense receipt needs review",
    resultTotal: "Total:",
    resultDate: "Date:",
    resultAmount: "Amount:",
    resultItems: "Items:",
    resultIssues: "Issues:",
    resultNoPurchase: "No purchase could be extracted.",
    resultNoExpense: "No expense could be extracted.",
    resultConcept: "Concept:",
    resultConceptUndefined: "not identified",
    resultConceptError: "classification error",
    resultConceptNotEvaluated: "not evaluated",
    purchaseProcessed: "Purchase processed successfully",
    expenseProcessed: "✅ Expense receipt processed",
    documentAmount: "Document amount:",
    date: "Date:",
    products: "Products:",
    manualConceptPrompt:
      "Could not automatically identify the financial concept. Select the corresponding concept.",
    manualConceptPromptExpense: "Select the corresponding financial concept.",
    conceptSelected: (concept: string) =>
      `Financial concept selected: ${concept}. The registration continuation was queued for processing.`,
    registrationDocument:
      "The purchase could not be recorded because the document contains invalid data.",
    registrationAuthorization:
      "The purchase could not be recorded because your authorization or identity is no longer valid.",
    registrationCatalog:
      "The purchase could not be recorded because the selected financial configuration is no longer available.",
    registrationPeriod:
      "The purchase could not be recorded because the financial period is closed or unavailable.",
    registrationConflict:
      "The purchase could not be recorded because the operation already has different stored data.",
    registrationTechnical:
      "The purchase registration could not be confirmed. Check Glória Finance or contact support.",
    expenseRegistrationDocument:
      "The expense could not be recorded because the document contains invalid data.",
    expenseRegistrationAuthorization:
      "The expense could not be recorded because your authorization or identity is no longer valid.",
    expenseRegistrationCatalog:
      "The expense could not be recorded because the selected financial configuration is no longer available.",
    expenseRegistrationPeriod:
      "The expense could not be recorded because the financial period is closed or unavailable.",
    expenseRegistrationConflict:
      "The expense could not be recorded because the operation already has different stored data.",
    expenseRegistrationTechnical:
      "The expense registration could not be confirmed. Check Glória Finance or contact support.",
    registered: "✅ Purchase recorded successfully",
    expenseRegistered: "✅ Expense recorded successfully",
    registeredDate: "Purchase date:",
    registeredExpenseDate: "Date:",
    registeredAmount: "Amount:",
    registeredExpenseAmount: "Amount:",
    registeredExpenseConcept: "Concept:",
    registeredExpenseCostCenter: "Cost center:",
    registeredExpenseAccount: "Account:",
    registeredConcept: "Financial concept:",
    registeredCostCenter: "Cost center:",
    registeredAccount: "Availability account:",
  },
}
export const telegramFlowText = (lang: string) =>
  catalogs[normalizeTelegramLinkReplyLocale(lang)]

export type TelegramFailureCategory =
  "document" | "unavailable" | "timeout" | "internal"

export function telegramAssistanceFailureMessage(
  lang: string,
  category: TelegramFailureCategory,
  sessionId: string,
  action: "PURCHASE" | "INCOME" | "EXPENSE" = "PURCHASE"
): string {
  const text = telegramFlowText(lang)
  const message =
    action === "INCOME"
      ? text.incomeFailure[category === "document" ? "document" : "technical"]
      : action === "EXPENSE"
        ? {
            document: text.failureDocumentExpense,
            unavailable: text.failureUnavailableExpense,
            timeout: text.failureTimeoutExpense,
            internal: text.failureInternalExpense,
          }[category]
        : {
            document: text.failureDocument,
            unavailable: text.failureUnavailable,
            timeout: text.failureTimeout,
            internal: text.failureInternal,
          }[category]
  return `${message}\n\n${text.reference} ${sessionId}`
}
export function stepPrompt(
  step: TelegramStep,
  lang: string,
  action: TelegramAction
): string {
  const text = telegramFlowText(lang)
  if (action === "INCOME") {
    if (step === "AVAILABILITY_ACCOUNT") return text.incomeAccount
    if (step === "DESCRIPTION") return text.incomeDescription
    if (step === "ATTACHMENTS") return text.incomeFiles
  }
  if (action === "EXPENSE" && step === "DESCRIPTION") {
    return text.expenseDescription
  }
  if (action === "EXPENSE" && step === "ATTACHMENTS") {
    return text.expenseFiles
  }
  return {
    COST_CENTER: text.cost,
    AVAILABILITY_ACCOUNT: text.account,
    FINANCIAL_CONCEPT: text.concept,
    DESCRIPTION: text.description,
    ATTACHMENTS: text.files,
    INCOME_AMOUNT: text.incomeAmount,
    INCOME_DATE_CHOICE: text.incomeDateChoice,
    INCOME_DATE: text.incomeDate,
  }[step]
}

type AssistanceConceptSummary = {
  financialConceptId: string | null
  status: "MATCHED" | "UNDEFINED" | "ERROR" | "NOT_EVALUATED"
  name?: string
}

export type AssistanceResultSummary =
  | (GloriaAssistancePurchaseResponse & {
      financialConcept: AssistanceConceptSummary
    })
  | (GloriaAssistanceExpenseResponse & {
      financialConcept: AssistanceConceptSummary
    })

export function telegramAssistanceResult(
  lang: string,
  result: AssistanceResultSummary
): string {
  const text = telegramFlowText(lang)
  const label =
    result.operationType === "EXPENSE"
      ? {
          VALID: text.resultValidExpense,
          INVALID: text.resultInvalidExpense,
          INCOMPLETE: text.resultIncompleteExpense,
          REVIEW_REQUIRED: text.resultReviewExpense,
        }[result.status]
      : {
          VALID: text.resultValid,
          INVALID: text.resultInvalid,
          INCOMPLETE: text.resultIncomplete,
          REVIEW_REQUIRED: text.resultReview,
        }[result.status]
  const lines = [label + " (" + result.status + ")"]

  if (result.operationType === "PURCHASE") {
    if (result.purchase) {
      lines.push(
        text.resultTotal +
          " " +
          result.purchase.total +
          (result.purchase.currency ? " " + result.purchase.currency : "")
      )
      lines.push(text.resultItems + " " + result.purchase.items.length)
    } else {
      lines.push(text.resultNoPurchase)
    }
  } else {
    if (result.expense) {
      if (result.expense.date) {
        lines.push(text.resultDate + " " + result.expense.date)
      }
      if (result.expense.amount) {
        lines.push(
          text.resultAmount +
            " " +
            result.expense.amount +
            (result.expense.currency ? " " + result.expense.currency : "")
        )
      }
    } else {
      lines.push(text.resultNoExpense)
    }
  }

  const concept = result.financialConcept
  const conceptStatus = concept?.status ?? "NOT_EVALUATED"
  const conceptLabel =
    conceptStatus === "MATCHED"
      ? (concept?.name ??
        concept?.financialConceptId ??
        text.resultConceptUndefined)
      : conceptStatus === "UNDEFINED"
        ? text.resultConceptUndefined
        : conceptStatus === "ERROR"
          ? text.resultConceptError
          : text.resultConceptNotEvaluated
  lines.push(
    text.resultConcept + " " + conceptLabel + " (" + conceptStatus + ")"
  )

  if (result.issues.length) {
    lines.push(text.resultIssues + " " + result.issues.length)
    for (const issue of result.issues.slice(0, 3)) {
      lines.push("- " + issue.message.slice(0, 200))
    }
  }

  return lines.join("\n")
}

function formatDocumentDate(dateStr?: string | null): string | undefined {
  if (!dateStr) return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr)
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`
  }
  return dateStr
}

export function telegramManualConceptSelectionMessage(
  lang: string,
  result: import("../services/GloriaAssistance.client").GloriaAssistanceResponse
): string {
  if (result.operationType === "INCOME")
    return telegramFlowText(lang).incomePrompt
  const text = telegramFlowText(lang)
  const lines: string[] = []

  if (result.operationType === "PURCHASE") {
    lines.push("**" + text.purchaseProcessed + "**")

    const purchase = result.purchase
    if (purchase) {
      if (purchase.purchaseDate) {
        const formattedDate = formatDocumentDate(purchase.purchaseDate)
        if (formattedDate) {
          lines.push(text.date + " " + formattedDate)
        }
      }
      const symbol =
        purchase.currency === "BRL" ? "R$" : (purchase.currency ?? "")
      lines.push(
        text.resultTotal + " " + (symbol ? symbol + " " : "") + purchase.total
      )
      lines.push(text.products + " " + purchase.items.length)
    }
  } else {
    lines.push("**" + text.expenseProcessed + "**")
    lines.push("")

    const expense = result.expense
    if (expense) {
      if (expense.date) {
        const formattedDate = formatDocumentDate(expense.date)
        if (formattedDate) {
          lines.push(text.date + " " + formattedDate)
        }
      }
      if (expense.amount) {
        lines.push(
          text.documentAmount +
            " " +
            expense.amount +
            (expense.currency ? " " + expense.currency : "")
        )
      }
    }
    lines.push("")
    lines.push(text.manualConceptPromptExpense)
    return lines.join("\n")
  }

  lines.push("")
  lines.push(text.manualConceptPrompt)

  return lines.join("\n")
}

export function telegramPurchaseRegistered(
  lang: string,
  params: {
    purchaseDate: string
    total: string
    currencySymbol: string
    financialConceptName: string
    costCenterName: string
    availabilityAccountName: string
  }
): string {
  const text = telegramFlowText(lang)
  const formattedDate =
    formatDocumentDate(params.purchaseDate) ?? params.purchaseDate
  return [
    text.registered,
    text.registeredDate + " " + formattedDate,
    text.registeredAmount + " " + params.currencySymbol + " " + params.total,
    text.registeredConcept + " " + params.financialConceptName,
    text.registeredCostCenter + " " + params.costCenterName,
    text.registeredAccount + " " + params.availabilityAccountName,
  ].join("\n")
}

export function telegramExpenseRegistered(
  lang: string,
  params: {
    expenseDate: string
    amount: string
    currencySymbol: string
    financialConceptName: string
    costCenterName: string
    availabilityAccountName: string
  }
): string {
  const text = telegramFlowText(lang)
  const formattedDate =
    formatDocumentDate(params.expenseDate) ?? params.expenseDate
  return [
    text.expenseRegistered,
    "",
    text.registeredExpenseDate + " " + formattedDate,
    text.registeredExpenseAmount +
      " " +
      params.currencySymbol +
      " " +
      params.amount,
    text.registeredExpenseConcept + " " + params.financialConceptName,
    text.registeredExpenseCostCenter + " " + params.costCenterName,
    text.registeredExpenseAccount + " " + params.availabilityAccountName,
  ].join("\n")
}

export type TelegramRegistrationFailureCategory =
  "document" | "authorization" | "catalog" | "period" | "conflict" | "technical"

export function telegramPurchaseRegistrationFailureMessage(
  lang: string,
  category: TelegramRegistrationFailureCategory
): string {
  const text = telegramFlowText(lang)
  return {
    document: text.registrationDocument,
    authorization: text.registrationAuthorization,
    catalog: text.registrationCatalog,
    period: text.registrationPeriod,
    conflict: text.registrationConflict,
    technical: text.registrationTechnical,
  }[category]
}

export function telegramExpenseRegistrationFailureMessage(
  lang: string,
  category: TelegramRegistrationFailureCategory
): string {
  const text = telegramFlowText(lang)
  return {
    document: text.expenseRegistrationDocument,
    authorization: text.expenseRegistrationAuthorization,
    catalog: text.expenseRegistrationCatalog,
    period: text.expenseRegistrationPeriod,
    conflict: text.expenseRegistrationConflict,
    technical: text.expenseRegistrationTechnical,
  }[category]
}

export function telegramIncomeRegistered(
  lang: string,
  record: import("@/Financial/domain").FinanceRecord
) {
  const text = telegramFlowText(lang)
  const account = record.getAvailabilityAccount()
  return [
    text.incomeRegistered,
    "",
    text.registeredExpenseDate +
      " " +
      record.getDate().toISOString().slice(0, 10),
    text.registeredExpenseAmount +
      " " +
      account.symbol +
      " " +
      record.getAmount().toFixed(2),
    text.registeredExpenseConcept +
      " " +
      record.getFinancialConcept().getName(),
    text.registeredExpenseAccount + " " + account.accountName,
  ].join("\n")
}
