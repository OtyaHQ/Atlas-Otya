import 'package:material_ui/material_ui.dart';

enum WorkspaceSection {
  overview(
    label: 'Overview',
    title: 'Overview workspace',
    description: 'Your company-wide operational overview.',
    icon: Icons.space_dashboard_outlined,
  ),
  retail(
    label: 'Retail',
    title: 'Retail workspace',
    description: 'Record sales and review transactions.',
    icon: Icons.point_of_sale_outlined,
  ),
  inventory(
    label: 'Inventory',
    title: 'Inventory workspace',
    description: 'Products, stock movements, suppliers and purchases.',
    icon: Icons.inventory_2_outlined,
  ),
  people(
    label: 'Staff',
    title: 'Staff workspace',
    description: 'Company members, invitations, roles and branch access.',
    icon: Icons.groups_outlined,
  ),
  mobileMoney(
    label: 'Mobile Money',
    title: 'Mobile Money',
    description:
        'Agency cash-in and cash-out history, separate from retail sales.',
    icon: Icons.account_balance_wallet_outlined,
  ),
  finance(
    label: 'Finance',
    title: 'Finance workspace',
    description: 'Cash sessions, provider float, journals and reconciliation.',
    icon: Icons.account_balance_wallet_outlined,
  ),
  reports(
    label: 'Reports',
    title: 'Reports workspace',
    description: 'Company-scoped operational and financial reporting.',
    icon: Icons.analytics_outlined,
  ),
  settings(
    label: 'Settings',
    title: 'Company settings',
    description: 'Company profile, branches, controls and preferences.',
    icon: Icons.settings_outlined,
  );

  const WorkspaceSection({
    required this.label,
    required this.title,
    required this.description,
    required this.icon,
  });

  final String label;
  final String title;
  final String description;
  final IconData icon;
}

