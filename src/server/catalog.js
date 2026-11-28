// The libraries worth reaching for first, by what a diagram is about.
// Each one was downloaded and read before it was listed: its items have real names, so an agent
// can pick one by name. Popular libraries whose items are unnamed are left out, because an agent
// cannot choose "item 7" without seeing it. `examples` are item names copied from the library.

export const CATALOG = [
  {
    topic: "aws",
    use_for: "Amazon Web Services architecture: compute, storage, databases, networking, messaging, security",
    libraries: [
      { id: "childishgirl/aws-architecture-icons", items: 249, examples: ["Lambda", "S3", "DynamoDB", "API Gateway", "SQS", "SNS", "CloudFront", "RDS", "EC2", "ECS", "EKS", "VPC", "Route 53", "CloudWatch", "Cognito", "Step Functions", "EventBridge", "Kinesis", "Aurora", "ElastiCache"] },
    ],
  },
  {
    topic: "google-cloud",
    use_for: "Google Cloud architecture",
    libraries: [{ id: "mguidoti/google-icons", items: 139, examples: ["API Gateway", "Anthos", "Apigee API Management"] }],
  },
  {
    topic: "azure",
    use_for: "Microsoft Azure architecture. Azure is split over several small libraries, so install the topic",
    libraries: [
      { id: "rockssk/microsoft-azure-cloud-icons", items: 19, examples: ["Azure Cosmos DB", "Azure SQL Database", "Azure Event Hubs", "Azure Data Factory"] },
      { id: "youritjang/azure-cloud-services", items: 19, examples: ["Key Vault", "Application Insights", "Azure DevOps", "Resource Group", "Subscription"] },
      { id: "7demonsrising/azure-compute", items: 17, examples: ["Container Apps", "Availability Sets"] },
      { id: "7demonsrising/azure-network", items: 29, examples: ["Firewalls", "NAT Gateways", "App Gateways", "Virtual Gateways"] },
      { id: "7demonsrising/azure-storage", items: 13, examples: ["Storage Explorer", "Data Shares"] },
      { id: "7demonsrising/azure-containers", items: 6, examples: ["Kubernetes Services", "Container Instances", "App Services"] },
    ],
  },
  {
    topic: "kubernetes",
    use_for: "Kubernetes clusters: pods, deployments, services, volumes, RBAC",
    libraries: [
      { id: "boemska-nik/kubernetes-icons", items: 74, examples: ["pod", "deploy", "svc", "ns", "rs", "ds"], note: "Each item also has a '-text' variant with its name written in, such as 'pod-text'." },
      { id: "lowess/kubernetes-icons-set", items: 19, examples: ["namespace", "volume", "pv", "pvc", "job", "cronjob", "serviceaccount", "rolebinding"] },
    ],
  },
  {
    topic: "system-design",
    use_for: "Provider-neutral architecture: servers, databases, queues, caches, clients, networks",
    libraries: [
      { id: "rohanp/system-design", items: 24, examples: ["Application server", "Relational DB", "Object Storage", "Cold Storage"] },
      { id: "anna-pastushko/architecture-diagram-components", items: 11, examples: ["User", "Users", "Device", "Docker", "GitHub", "Slack", "VPC", "Private subnet", "Public subnet"] },
      { id: "dwelle/network-topology-icons", items: 10, examples: ["Server", "Router", "Switch", "Firewall", "VPN", "Hub"] },
      { id: "oehrlis/db-eng", items: 39, examples: ["Database", "RDBMS Database", "Classified Database"] },
    ],
  },
  {
    topic: "patterns",
    use_for: "Named cloud design patterns as ready drawings: retry, circuit breaker, bulkhead",
    libraries: [{ id: "michelcaradec/cloud-design-patterns", items: 24, examples: ["Retry Logic", "Circuit breaker", "Bulkhead", "Observability"] }],
  },
  {
    topic: "logos",
    use_for: "Logos of tools: data platforms, frameworks, CI and delivery",
    libraries: [
      { id: "chuqbach/data-platform", items: 33, examples: ["Kafka", "Spark", "Airflow", "dbt", "Databricks", "Elasticsearch", "Cassandra", "Trino", "Iceberg", "MinIO", "Superset"] },
      { id: "pclainchard/it-logos", items: 31, examples: ["Docker", "Angular v2", "Argo CD", "Firebase", "Flux CD"] },
    ],
  },
  {
    topic: "people",
    use_for: "Users, actors and roles in a flow or a user journey",
    libraries: [
      { id: "youritjang/stick-figures", items: 9, examples: ["Stick man", "Girl", "Guy", "Grandma", "Child", "Shrug", "Happy", "Sad"] },
      { id: "dhtoran/stick-people", items: 7, examples: ["Stick man standard", "Stick man talking", "Stick woman thinking"] },
    ],
  },
  {
    topic: "icons",
    use_for: "Everyday symbols: document, message, search, lock, home, chart, clipboard",
    libraries: [
      { id: "xxxdeveloper/icons", items: 65, examples: ["documents", "message", "clipboard", "notes", "table", "attachment"] },
      { id: "ferminrp/awesome-icons", items: 24, examples: ["Menu", "Search", "Delete", "Home", "Lock", "Time", "Bookmark", "Chart"] },
      { id: "xxxdeveloper/system-icons", items: 24, examples: ["document", "filter", "warn", "application", "file", "star", "bar graph", "tree", "book", "picture"] },
    ],
  },
  {
    topic: "wireframes",
    use_for: "Screen mockups: buttons, inputs, toggles, dropdowns, alerts, placeholders",
    libraries: [
      { id: "gabrielamacakova/basic-ux-wireframing-elements", items: 69, examples: ["Image placeholder", "Profile photo", "Boxed toggle (ON)", "Boxed toggle (OFF)"] },
      { id: "spfr/lo-fi-wireframing-kit", items: 23, examples: ["Buttons", "Input Fields", "Dropdown", "Alerts", "Forms", "Tags", "Badges", "Breadcrumbs", "Charts"] },
    ],
  },
  {
    topic: "charts",
    use_for: "Hand-drawn chart shapes to explain an idea. For real numbers use an HTML card",
    libraries: [{ id: "dbssticky/data-viz", items: 32, examples: ["Bar", "Stacked bar", "Grouped bar", "Column", "Line"] }],
  },
  {
    topic: "uml",
    use_for: "UML activity diagrams and information architecture",
    libraries: [
      { id: "https-github-com-papacrispy/uml-library-activity-diagram", items: 16, examples: ["Initial State", "Final State", "Action Box", "Decision Box_1", "Fork/ Join Node"] },
      { id: "inwardmovement/information-architecture", items: 17, examples: ["page", "file", "page stack", "cluster", "decision point", "conditional branch"] },
    ],
  },
  {
    topic: "data-structures",
    use_for: "Arrays, linked lists, trees and tables for teaching algorithms",
    libraries: [{ id: "intradeus/algorithms-and-data-structures-arrays-matrices-trees", items: 22, examples: ["Array - 10", "Array numbered - 10", "Linked List horizontal - 5", "Tree - 3", "Matrix - 3x3"] }],
  },
];

export const TOPICS = CATALOG.map((entry) => entry.topic);

/** The catalog entries for the words: a topic named outright wins, else any entry that mentions a word. */
export function catalogFor(query = "") {
  const words = String(query).toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (!words.length) return CATALOG;
  const named = CATALOG.filter((entry) => words.some((word) => entry.topic === word || entry.topic.split("-").includes(word)));
  if (named.length) return named;
  const text = (entry) => `${entry.use_for} ${entry.libraries.map((lib) => `${lib.id} ${lib.examples.join(" ")}`).join(" ")}`.toLowerCase();
  return CATALOG.filter((entry) => words.some((word) => text(entry).includes(word)));
}

export function topicLibraries(topic) {
  const wanted = String(topic).toLowerCase().replace(/[\s_]+/g, "-");
  const entry = CATALOG.find((e) => e.topic === wanted) ?? CATALOG.find((e) => e.topic.startsWith(wanted) || wanted.startsWith(e.topic));
  return entry ? entry.libraries.map((lib) => lib.id) : null;
}
