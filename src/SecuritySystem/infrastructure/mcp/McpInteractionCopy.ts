import { MCP_AGENDA_CREATE_POLICY } from "./McpAgendaToolPolicy"
import { MCP_READ_TOOL_POLICIES } from "./McpReadToolPolicy"
import { MCP_EXPENSE_TOOL_POLICY } from "./McpExpenseToolPolicy"
import { MCP_EXPENSE_RECORD_TOOL_POLICY } from "./McpExpenseRecordToolPolicy"
import {
  MCP_PURCHASE_TOOL_POLICY,
  MCP_PURCHASE_RECORD_TOOL_POLICY,
} from "./McpPurchaseToolPolicy"
import {
  MCP_INCOME_TOOL_POLICY,
  MCP_INCOME_RECORD_TOOL_POLICY,
  MCP_INCOME_BANK_TOOL_POLICY,
} from "./McpIncomeToolPolicy"

type Language = "pt-BR" | "es" | "en"
type ScopeCopy = { label: string; detail: string }
type InteractionCopy = {
  secure: string
  loginTitle: string
  loginIntro: string
  client: string
  email: string
  password: string
  signIn: string
  loginNote: string
  consentTitle: string
  consentIntro: string
  church: string
  permissions: string
  choose: string
  permit: string
  deny: string
  agendaConsentTitle: string
  agendaConsentIntro: string
  agendaNote: string
  readOnly: string
  combinedConsentTitle: string
  combinedNote: string
  expenseConsentTitle: string
  expenseNote: string
  expenseRecordConsentTitle: string
  expensePrepareWithDelegationDetail: string
  expenseRecordIntro: string
  expenseRecordNote: string
  purchaseConsentTitle: string
  purchaseNote: string
  purchaseRecordConsentTitle: string
  purchaseRecordNote: string
  purchasePrepareWithDelegationDetail: string
  incomeConsentTitle: string
  incomeConsentIntro: string
  incomeChoose: string
  incomeNote: string
  incomeRecordConsentTitle: string
  combinedRecordConsentTitle: string
  incomeRecordNote: string
  combinedRecordNote: string
  incomePrepareWithDelegationDetail: string
  working: string
  invalidCredentials: string
  restart: string
  errorTitle: string
  noScript: string
  scopes: Record<string, ScopeCopy>
}

const scope = MCP_READ_TOOL_POLICIES
const copies: Record<Language, InteractionCopy> = {
  "pt-BR": {
    secure: "Conexão segura",
    loginTitle: "Entre na sua conta Gloria Finance",
    loginIntro:
      "Confirme sua identidade antes de decidir quais dados compartilhar.",
    client: "Aplicativo solicitante",
    email: "E-mail",
    password: "Senha",
    signIn: "Entrar",
    loginNote:
      "Entrar não concede acesso. Você escolherá as permissões depois. Para cancelar antes de entrar, feche esta página.",
    consentTitle: "Autorizar acesso de leitura",
    consentIntro:
      "Escolha o que o aplicativo poderá consultar em nome da sua igreja.",
    church: "Igreja",
    permissions: "Permissões solicitadas",
    choose: "Selecione pelo menos uma permissão de leitura.",
    permit: "Autorizar selecionadas",
    deny: "Negar acesso",
    agendaConsentTitle: "Autorizar acesso e criação de eventos",
    agendaConsentIntro:
      "Escolha as permissões do aplicativo em nome da sua igreja.",
    agendaNote:
      "Se concedida, a autorização de agenda permite consultar nomes de membros e departamentos e criar eventos em rascunho, sem publicar nem enviar avisos. O Gloria Finance não pode verificar uma aprovação pessoal por operação no aplicativo.",
    readOnly:
      "Nenhuma destas permissões permite criar ou alterar registros. O acesso também depende das suas permissões atuais na igreja.",
    combinedConsentTitle:
      "Autorizar acesso e preparação de receitas e despesas",
    combinedNote:
      "Preparar receitas ou despesas não registra dinheiro, não efetua pagamentos nem modifica saldos. A confirmação pessoal no Gloria Finance é obrigatória. O acesso depende das suas permissões atuais.",
    expenseConsentTitle: "Autorizar acesso e preparação de despesas",
    expenseNote:
      "Preparar um lançamento não modifica saldos. Confirmação pessoal obrigatória.",
    expenseRecordConsentTitle: "Autorizar registro delegado de despesas",
    expensePrepareWithDelegationDetail:
      "Consultar opções e preparar despesas sem registrar ou pagar; é necessária confirmação pessoal ou autorização separada de registro delegado.",
    expenseRecordIntro:
      "Escolha o acesso que o aplicativo poderá usar em nome da sua igreja.",
    expenseRecordNote:
      "Preparar não altera saldos. Autorizar o registro delegado permite contabilizar despesas já pagas e reduzir saldos, sem efetuar pagamentos. O Gloria Finance não pode verificar uma aprovação pessoal por operação no aplicativo. Receitas e compras continuam exigindo confirmação pessoal no Gloria Finance.",
    purchaseConsentTitle: "Autorizar acesso e preparações",
    purchaseRecordConsentTitle: "Autorizar registro delegado de operações",
    purchaseRecordNote:
      "Preparar não altera saldos. Se concedida, a autorização de compra permite registrar compras já pagas com a factura original, alterando registros financeiros e saldos. O Gloria Finance não pode verificar uma aprovação pessoal por operação no aplicativo. As demais autorizações delegadas selecionadas têm os efeitos descritos em cada permissão. Sem autorização delegada de registro, a confirmação pessoal no Gloria Finance é necessária. Não realiza pagamentos nem compras a crédito.",
    purchasePrepareWithDelegationDetail:
      "Preparar compras já pagas; exige a factura original e confirmação pessoal ou autorização separada de registro delegado. Não realiza pagamentos.",
    purchaseNote:
      "Preparar operações não modifica saldos. A confirmação pessoal no Gloria Finance é obrigatória. O acesso depende das suas permissões atuais.",
    incomeConsentTitle: "Autorizar acesso e preparação de receitas",
    incomeRecordConsentTitle: "Autorizar registro delegado de receitas",
    combinedRecordConsentTitle:
      "Autorizar registro delegado de receitas e despesas",
    incomeRecordNote:
      "Preparar não altera saldos. Autorizar o registro delegado de receitas permite contabilizar dinheiro já recebido em caixa e aumentar saldos, sem realizar cobranças, pagamentos ou transferências. O Gloria Finance não pode verificar uma aprovação pessoal por operação no aplicativo. Despesas sem autorização delegada e compras continuam exigindo confirmação pessoal no Gloria Finance.",
    combinedRecordNote:
      "Preparar não altera saldos. As autorizações delegadas de receitas e despesas permitem contabilizar dinheiro já recebido em caixa e despesas já pagas, alterando registros e saldos. Não realizam cobranças, pagamentos ou transferências. O Gloria Finance não pode verificar uma aprovação pessoal por operação no aplicativo. Compras continuam exigindo confirmação pessoal no Gloria Finance.",
    incomePrepareWithDelegationDetail:
      "Consultar opções e preparar receitas em caixa sem registrar dinheiro; é necessária confirmação pessoal ou autorização separada de registro delegado.",
    incomeConsentIntro:
      "Escolha quais consultas ou preparações o aplicativo poderá fazer em nome da sua igreja.",
    incomeChoose: "Selecione pelo menos uma permissão.",
    incomeNote:
      "Preparar uma receita não registra dinheiro nem modifica saldos. A confirmação pessoal no Gloria Finance é obrigatória. O acesso depende das suas permissões atuais.",
    working: "Aguarde…",
    invalidCredentials: "E-mail ou senha inválidos. Tente novamente.",
    restart:
      "Não foi possível continuar. Volte ao aplicativo solicitante e inicie uma nova conexão.",
    errorTitle: "Conexão indisponível",
    noScript:
      "Esta página necessita de JavaScript para continuar com segurança.",
    scopes: {
      [MCP_AGENDA_CREATE_POLICY.scope]: {
        label: "Criar eventos em rascunho (delegado)",
        detail:
          "Consultar membros aprovados e departamentos ativos e criar eventos em rascunho. Não publica nem envia avisos.",
      },
      [scope.churchContext.scope]: {
        label: "Contexto da igreja",
        detail: "Consultar o nome, idioma e fuso horário efetivos da igreja.",
      },
      [scope.balances.scope]: {
        label: "Saldos das contas",
        detail: "Consultar saldos acumulados de contas ativas, por moeda.",
      },
      [scope.summary.scope]: {
        label: "Resumo financeiro mensal",
        detail: "Consultar receitas, despesas e resultado por moeda.",
      },
      [scope.records.scope]: {
        label: "Registros financeiros",
        detail: "Consultar lançamentos por período, sem modificar registros.",
      },
      [scope.agenda.scope]: {
        label: "Agenda pública",
        detail:
          "Consultar eventos públicos publicados, próximos ou em andamento.",
      },
      [scope.cashflow.scope]: {
        label: "Fluxo de caixa realizado",
        detail:
          "Consultar entradas, saídas e saldo do fluxo histórico por moeda.",
      },
      [MCP_EXPENSE_TOOL_POLICY.scope]: {
        label: "Preparar despesas já pagas",
        detail:
          "Consultar opções e preparar despesas; não efetua pagamentos. Requer confirmação pessoal.",
      },
      [MCP_EXPENSE_RECORD_TOOL_POLICY.scope]: {
        label: "Registrar despesas já pagas (delegado)",
        detail:
          "Permite ao aplicativo contabilizar uma despesa preparada, alterando os registros financeiros e saldos, sem pagamento ou transferência. Não exige confirmação pessoal no Gloria Finance.",
      },
      [MCP_INCOME_TOOL_POLICY.scope]: {
        label: "Preparar receitas em caixa",
        detail:
          "Consultar opções de conta e conceito, preparar receitas recebidas e consultar o estado da preparação. Não registra dinheiro; requer confirmação pessoal.",
      },
      [MCP_INCOME_RECORD_TOOL_POLICY.scope]: {
        label: "Registrar receitas em caixa já recebidas (delegado)",
        detail:
          "Permite ao aplicativo contabilizar uma receita em caixa preparada, alterando os registros financeiros e aumentando saldos, sem cobrança, pagamento ou transferência. Não exige confirmação pessoal no Gloria Finance.",
      },
      [MCP_INCOME_BANK_TOOL_POLICY.scope]: {
        label: "Receitas recebidas em banco manual (delegado)",
        detail:
          "Autoriza preparar e contabilizar receitas já recebidas em uma conta bancária manual, com comprovante original, em conjunto com as permissões de preparação e registro. Altera registros e saldos; não realiza cobranças, conciliação, pagamentos, transferências ou contribuições individuais. Contas integradas a provedores não são elegíveis.",
      },
      [MCP_PURCHASE_TOOL_POLICY.scope]: {
        label: "Preparar compras pagas",
        detail:
          "Preparar compras já pagas; exige fatura e confirmação pessoal. Não realiza pagamentos.",
      },
      [MCP_PURCHASE_RECORD_TOOL_POLICY.scope]: {
        label: "Registrar compras já pagas (delegado)",
        detail:
          "Permite ao aplicativo registrar uma compra preparada com a factura original, alterando registros financeiros e saldos. Não exige confirmação pessoal no Gloria Finance; não efetua pagamentos, transferências ou compras a crédito.",
      },
      offline_access: {
        label: "Manter a conexão",
        detail:
          "Permitir renovar o acesso concedido sem entrar novamente, até revogar a conexão. Não adiciona outras permissões.",
      },
    },
  },
  es: {
    secure: "Conexión segura",
    loginTitle: "Ingresa a tu cuenta de Gloria Finance",
    loginIntro: "Confirma tu identidad antes de decidir qué datos compartir.",
    client: "Aplicación solicitante",
    email: "Correo electrónico",
    password: "Contraseña",
    signIn: "Ingresar",
    loginNote:
      "Ingresar no concede acceso. Después elegirás los permisos. Para cancelar antes de ingresar, cierra esta página.",
    consentTitle: "Autorizar acceso de lectura",
    consentIntro:
      "Elige qué datos podrá consultar la aplicación en nombre de tu iglesia.",
    church: "Iglesia",
    permissions: "Permisos solicitados",
    choose: "Selecciona al menos un permiso de lectura.",
    permit: "Autorizar seleccionados",
    deny: "Denegar acceso",
    agendaConsentTitle: "Autorizar acceso y creación de eventos",
    agendaConsentIntro:
      "Elige los permisos del aplicativo en nombre de tu iglesia.",
    agendaNote:
      "Si se concede, el permiso de agenda permite consultar nombres de miembros y departamentos y crear eventos como borrador, sin publicar ni enviar avisos. Gloria Finance no puede verificar una aprobación personal por operación en el aplicativo.",
    readOnly:
      "Ninguno de estos permisos permite crear ni cambiar registros. El acceso también depende de tus permisos actuales en la iglesia.",
    combinedConsentTitle: "Autorizar acceso y preparación de ingresos y gastos",
    combinedNote:
      "Preparar ingresos o gastos no registra dinero, no ejecuta pagos ni modifica saldos. La confirmación personal en Gloria Finance es obligatoria. El acceso depende de tus permisos actuales.",
    expenseConsentTitle: "Autorizar acceso y preparación de gastos",
    expenseNote:
      "Preparar un registro no modifica saldos. Es obligatoria la confirmación personal.",
    expenseRecordConsentTitle: "Autorizar registro delegado de gastos",
    expensePrepareWithDelegationDetail:
      "Consultar opciones y preparar gastos sin registrarlos ni pagarlos; requiere confirmación personal o autorización separada de registro delegado.",
    expenseRecordIntro:
      "Elige qué acceso podrá utilizar la aplicación en nombre de tu iglesia.",
    expenseRecordNote:
      "Preparar no modifica saldos. Autorizar el registro delegado permite contabilizar gastos ya pagados y reducir saldos, sin realizar pagos. Gloria Finance no puede verificar una aprobación personal por operación dentro de la aplicación. Los ingresos y las compras siguen requiriendo confirmación personal en Gloria Finance.",
    purchaseConsentTitle: "Autorizar acceso y preparaciones",
    purchaseRecordConsentTitle: "Autorizar registro delegado de operaciones",
    purchaseRecordNote:
      "Preparar no modifica saldos. Si se concede, la autorización de compras permite registrar compras ya pagadas con la factura original, cambiando registros financieros y saldos. Gloria Finance no puede verificar una aprobación personal por operación dentro de la aplicación. Las demás autorizaciones delegadas seleccionadas tienen los efectos descritos en cada permiso. Sin autorización delegada de registro se requiere confirmación personal en Gloria Finance. No realiza pagos ni compras a crédito.",
    purchasePrepareWithDelegationDetail:
      "Preparar compras ya pagadas; exige factura original y confirmación personal o autorización separada de registro delegado. No realiza pagos.",
    purchaseNote:
      "Preparar operaciones no modifica saldos. La confirmación personal en Gloria Finance es obligatoria. El acceso depende de tus permisos actuales.",
    incomeConsentTitle: "Autorizar acceso y preparación de ingresos",
    incomeRecordConsentTitle: "Autorizar registro delegado de ingresos",
    combinedRecordConsentTitle:
      "Autorizar registro delegado de ingresos y gastos",
    incomeRecordNote:
      "Preparar no modifica saldos. Autorizar el registro delegado de ingresos permite contabilizar dinero ya recibido en efectivo y aumentar saldos, sin efectuar cobros, pagos ni transferencias. Gloria Finance no puede verificar una aprobación personal por operación dentro de la aplicación. Los gastos sin autorización delegada y las compras siguen requiriendo confirmación personal en Gloria Finance.",
    combinedRecordNote:
      "Preparar no modifica saldos. Las autorizaciones delegadas de ingresos y gastos permiten contabilizar dinero ya recibido en efectivo y gastos ya pagados, modificando registros y saldos. No realizan cobros, pagos ni transferencias. Gloria Finance no puede verificar una aprobación personal por operación dentro de la aplicación. Las compras siguen requiriendo confirmación personal en Gloria Finance.",
    incomePrepareWithDelegationDetail:
      "Consultar opciones y preparar ingresos en efectivo sin registrarlos; requiere confirmación personal o autorización separada de registro delegado.",
    incomeConsentIntro:
      "Elige qué consultas o preparaciones podrá realizar la aplicación en nombre de tu iglesia.",
    incomeChoose: "Selecciona al menos un permiso.",
    incomeNote:
      "Preparar un ingreso no registra dinero ni modifica saldos. La confirmación personal en Gloria Finance es obligatoria. El acceso depende de tus permisos actuales.",
    working: "Espera un momento…",
    invalidCredentials: "Correo o contraseña no válidos. Intenta de nuevo.",
    restart:
      "No se pudo continuar. Vuelve a la aplicación solicitante e inicia una nueva conexión.",
    errorTitle: "Conexión no disponible",
    noScript: "Esta página necesita JavaScript para continuar de forma segura.",
    scopes: {
      [MCP_AGENDA_CREATE_POLICY.scope]: {
        label: "Crear eventos como borrador (delegado)",
        detail:
          "Consultar miembros aprobados y departamentos activos y crear eventos como borrador. No publica ni envía avisos.",
      },
      [scope.churchContext.scope]: {
        label: "Contexto de la iglesia",
        detail:
          "Consultar el nombre, idioma y zona horaria efectivos de la iglesia.",
      },
      [scope.balances.scope]: {
        label: "Saldos de las cuentas",
        detail: "Consultar saldos acumulados de cuentas activas, por moneda.",
      },
      [scope.summary.scope]: {
        label: "Resumen financiero mensual",
        detail: "Consultar ingresos, gastos y resultado por moneda.",
      },
      [scope.records.scope]: {
        label: "Registros financieros",
        detail: "Consultar registros por período, sin modificarlos.",
      },
      [scope.agenda.scope]: {
        label: "Agenda pública",
        detail: "Consultar eventos públicos publicados, próximos o en curso.",
      },
      [scope.cashflow.scope]: {
        label: "Flujo de caja realizado",
        detail:
          "Consultar entradas, salidas y saldo del flujo histórico por moneda.",
      },
      [MCP_EXPENSE_TOOL_POLICY.scope]: {
        label: "Preparar gastos ya pagados",
        detail:
          "Consultar opciones y preparar gastos; no ejecuta pagos. Requiere confirmación personal.",
      },
      [MCP_EXPENSE_RECORD_TOOL_POLICY.scope]: {
        label: "Registrar gastos ya pagados (delegado)",
        detail:
          "Permite a la aplicación contabilizar un gasto preparado, cambiando registros financieros y saldos, sin pagos ni transferencias. No requiere confirmación personal en Gloria Finance.",
      },
      [MCP_INCOME_TOOL_POLICY.scope]: {
        label: "Preparar ingresos en efectivo",
        detail:
          "Consultar opciones de cuenta y concepto, preparar ingresos recibidos y consultar el estado del borrador. No registra dinero; requiere confirmación personal.",
      },
      [MCP_INCOME_RECORD_TOOL_POLICY.scope]: {
        label: "Registrar ingresos en efectivo ya recibidos (delegado)",
        detail:
          "Permite a la aplicación contabilizar un ingreso en efectivo preparado, cambiando registros financieros y aumentando saldos, sin cobros, pagos ni transferencias. No requiere confirmación personal en Gloria Finance.",
      },
      [MCP_INCOME_BANK_TOOL_POLICY.scope]: {
        label: "Ingresos recibidos en banco manual (delegado)",
        detail:
          "Autoriza preparar y contabilizar ingresos ya recibidos en una cuenta bancaria manual, con comprobante original, junto con los permisos de preparación y registro. Modifica registros y saldos; no realiza cobros, conciliación, pagos, transferencias ni contribuciones individuales. No admite cuentas integradas a proveedores.",
      },
      [MCP_PURCHASE_TOOL_POLICY.scope]: {
        label: "Preparar compras pagadas",
        detail:
          "Preparar compras ya pagadas; exige factura y confirmación personal. No realiza pagos.",
      },
      [MCP_PURCHASE_RECORD_TOOL_POLICY.scope]: {
        label: "Registrar compras ya pagadas (delegado)",
        detail:
          "Permite a la aplicación registrar una compra preparada con la factura original, cambiando registros financieros y saldos. No requiere confirmación personal en Gloria Finance; no efectúa pagos, transferencias ni compras a crédito.",
      },
      offline_access: {
        label: "Mantener la conexión",
        detail:
          "Permitir renovar el acceso concedido sin ingresar nuevamente, hasta revocar la conexión. No añade otros permisos.",
      },
    },
  },
  en: {
    secure: "Secure connection",
    loginTitle: "Sign in to your Gloria Finance account",
    loginIntro: "Confirm your identity before deciding which data to share.",
    client: "Requesting application",
    email: "Email",
    password: "Password",
    signIn: "Sign in",
    loginNote:
      "Signing in does not grant access. You will choose permissions next. To cancel before signing in, close this page.",
    consentTitle: "Authorize read access",
    consentIntro:
      "Choose what the application may read on behalf of your church.",
    church: "Church",
    permissions: "Requested permissions",
    choose: "Select at least one read permission.",
    permit: "Authorize selected",
    deny: "Deny access",
    agendaConsentTitle: "Authorize access and event creation",
    agendaConsentIntro:
      "Choose the permissions the application may use on behalf of your church.",
    agendaNote:
      "If granted, agenda permission allows lookup of member and department names and creation of draft events, without publishing or sending notifications. Gloria Finance cannot verify personal approval for each operation within the application.",
    readOnly:
      "None of these permissions allow creating or changing records. Access also depends on your current permissions in the church.",
    combinedConsentTitle: "Authorize access and income and expense preparation",
    combinedNote:
      "Preparing income or expenses does not record money, make payments or change balances. Personal confirmation in Gloria Finance is required. Access depends on your current permissions.",
    expenseConsentTitle: "Authorize access and expense preparation",
    expenseNote:
      "Preparing a record does not change balances. Personal confirmation is required.",
    expenseRecordConsentTitle: "Authorize delegated expense recording",
    expensePrepareWithDelegationDetail:
      "List options and prepare expenses without recording or paying them; requires personal confirmation or separate delegated recording authorization.",
    expenseRecordIntro:
      "Choose which access the application may use on behalf of your church.",
    expenseRecordNote:
      "Preparation does not change balances. Authorizing delegated recording allows recording already-paid expenses and reducing balances without making payments. Gloria Finance cannot verify personal approval of each operation within the application. Income and purchases still require personal confirmation in Gloria Finance.",
    purchaseConsentTitle: "Authorize access and preparations",
    purchaseRecordConsentTitle: "Authorize delegated recording of operations",
    purchaseRecordNote:
      "Preparation does not change balances. If granted, purchase recording authorization allows recording already-paid purchases with the original invoice, changing financial records and balances. Gloria Finance cannot verify personal approval of each operation within the application. Other selected delegated authorizations have the effects described in each permission. Without delegated recording authorization, personal confirmation in Gloria Finance is required. No payments or credit purchases are made.",
    purchasePrepareWithDelegationDetail:
      "Prepare already-paid purchases; requires the original invoice and personal confirmation or separate delegated recording authorization. No payments are made.",
    purchaseNote:
      "Preparing operations does not change balances. Personal confirmation in Gloria Finance is required. Access depends on your current permissions.",
    incomeConsentTitle: "Authorize access and income preparation",
    incomeRecordConsentTitle: "Authorize delegated income recording",
    combinedRecordConsentTitle:
      "Authorize delegated income and expense recording",
    incomeRecordNote:
      "Preparation does not change balances. Authorizing delegated income recording allows recording cash already received and increasing balances, without collecting money, making payments or transferring funds. Gloria Finance cannot verify personal approval of each operation within the application. Expenses without delegated authorization and purchases still require personal confirmation in Gloria Finance.",
    combinedRecordNote:
      "Preparation does not change balances. Delegated income and expense authorizations allow recording cash already received and expenses already paid, changing records and balances. They do not collect money, make payments or transfer funds. Gloria Finance cannot verify personal approval of each operation within the application. Purchases still require personal confirmation in Gloria Finance.",
    incomePrepareWithDelegationDetail:
      "List options and prepare received cash income without recording money; requires personal confirmation or separate delegated recording authorization.",
    incomeConsentIntro:
      "Choose which queries or preparations the application can perform on behalf of your church.",
    incomeChoose: "Select at least one permission.",
    incomeNote:
      "Preparing income does not record money or change balances. Personal confirmation in Gloria Finance is required. Access depends on your current permissions.",
    working: "Please wait…",
    invalidCredentials: "Invalid email or password. Please try again.",
    restart:
      "Could not continue. Return to the requesting application and start a new connection.",
    errorTitle: "Connection unavailable",
    noScript: "This page requires JavaScript to continue securely.",
    scopes: {
      [MCP_AGENDA_CREATE_POLICY.scope]: {
        label: "Create draft events (delegated)",
        detail:
          "Look up approved members and active departments and create draft events. Does not publish or send notifications.",
      },
      [scope.churchContext.scope]: {
        label: "Church context",
        detail:
          "Read the church's display name, effective language and time zone.",
      },
      [scope.balances.scope]: {
        label: "Account balances",
        detail: "Read accumulated balances of active accounts, by currency.",
      },
      [scope.summary.scope]: {
        label: "Monthly financial summary",
        detail: "Read income, expenses and result by currency.",
      },
      [scope.records.scope]: {
        label: "Financial records",
        detail: "Read financial records for a period, without modifying them.",
      },
      [scope.agenda.scope]: {
        label: "Public schedule",
        detail:
          "Read published public events that are upcoming or in progress.",
      },
      [scope.cashflow.scope]: {
        label: "Realized cash flow",
        detail:
          "Read historical cash inflows, outflows and flow balance by currency.",
      },
      [MCP_EXPENSE_TOOL_POLICY.scope]: {
        label: "Prepare already-paid expenses",
        detail:
          "List options and prepare expenses; does not make payments. Requires personal confirmation.",
      },
      [MCP_EXPENSE_RECORD_TOOL_POLICY.scope]: {
        label: "Record already-paid expenses (delegated)",
        detail:
          "Allows the application to record a prepared expense, changing financial records and balances without payments or transfers. Does not require personal confirmation in Gloria Finance.",
      },
      [MCP_INCOME_TOOL_POLICY.scope]: {
        label: "Prepare received cash income",
        detail:
          "List account and concept options, prepare received income and read draft status. Does not record money; requires personal confirmation.",
      },
      [MCP_INCOME_RECORD_TOOL_POLICY.scope]: {
        label: "Record already-received cash income (delegated)",
        detail:
          "Allows the application to record prepared cash income, changing financial records and increasing balances without collecting money, making payments or transferring funds. Does not require personal confirmation in Gloria Finance.",
      },
      [MCP_INCOME_BANK_TOOL_POLICY.scope]: {
        label: "Received income in manual bank accounts (delegated)",
        detail:
          "Authorizes preparing and recording income already received in a manual bank account with the original receipt, together with preparation and recording permissions. Changes financial records and balances; does not collect money, reconcile payments, transfer funds, or register individual member contributions. Provider-connected accounts are not eligible.",
      },
      [MCP_PURCHASE_TOOL_POLICY.scope]: {
        label: "Prepare paid purchases",
        detail:
          "Prepare already-paid purchases; requires an invoice and personal confirmation. No payments are made.",
      },
      [MCP_PURCHASE_RECORD_TOOL_POLICY.scope]: {
        label: "Record already-paid purchases (delegated)",
        detail:
          "Allows the application to record a prepared purchase with the original invoice, changing financial records and balances. Does not require personal confirmation in Gloria Finance; does not make payments, transfers or credit purchases.",
      },
      offline_access: {
        label: "Keep the connection",
        detail:
          "Allow renewing granted access without signing in again, until the connection is revoked. This adds no other permissions.",
      },
    },
  },
}

export function interactionCopy(acceptLanguage: string | null): {
  language: Language
  copy: InteractionCopy
} {
  const preferred = (acceptLanguage ?? "")
    .split(",")
    .map((value) => {
      const [tag, weight] = value.trim().split(";")
      const quality =
        weight === undefined
          ? 1
          : /^q=(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/.test(weight.trim())
            ? Number(weight.trim().slice(2))
            : 0
      return { tag: tag?.toLowerCase().split("-")[0], quality }
    })
    .filter((item) => item.quality > 0)
    .sort((a, b) => b.quality - a.quality)
  const selected = preferred.find((item) =>
    ["pt", "es", "en"].includes(item.tag ?? "")
  )?.tag
  const language: Language =
    selected === "es" || selected === "en" ? selected : "pt-BR"
  return { language, copy: copies[language] }
}
