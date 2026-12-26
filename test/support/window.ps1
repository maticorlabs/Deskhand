# A small window for the tests. It belongs to this process only and never takes the focus by itself.
param([string]$Title)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
public class QuietForm : System.Windows.Forms.Form { protected override bool ShowWithoutActivation { get { return true; } } }
'@
$form = New-Object QuietForm
$form.Text = $Title; $form.StartPosition = 'Manual'; $form.Location = New-Object Drawing.Point 40, 40; $form.Size = New-Object Drawing.Size 420, 380
function Add-Control($type, $text, $y, $x = 10, $width = 120) {
    $control = New-Object "Windows.Forms.$type"
    $control.Text = $text; $control.Location = New-Object Drawing.Point $x, $y; $control.Width = $width
    $form.Controls.Add($control); $control
}
$null = Add-Control Label 'Customer' 10; $customer = Add-Control TextBox '' 10 140 200
$null = Add-Control Label 'Secret' 40; $secret = Add-Control TextBox 'hidden-value-123' 40 140 200; $secret.UseSystemPasswordChar = $true
$urgent = Add-Control CheckBox 'Urgent' 70
$status = Add-Control Label 'ready' 100 10 380
$greet = Add-Control Button 'Greet' 130; $greet.Add_Click({ $status.Text = "Hello $($customer.Text), urgent: $($urgent.Checked)" })
$delete = Add-Control Button 'Delete record' 160; $delete.Add_Click({ $status.Text = 'deleted' })
$null = Add-Control Button 'Apply' 190; $null = Add-Control Button 'Apply' 190 140
$dialog = Add-Control Button 'Details' 220; $dialog.Add_Click({ $null = [Windows.Forms.MessageBox]::Show($form, 'More text', "$Title details") })
$off = Add-Control Button 'Switched off' 250; $off.Enabled = $false
$menu = New-Object Windows.Forms.MainMenu
$tools = $menu.MenuItems.Add('Tools'); $null = $tools.MenuItems.Add('Frobnicate')
$direct = $menu.MenuItems.Add('Transmogrify'); $direct.Add_Click({ $status.Text = 'transmogrified' })
$form.Menu = $menu
$form.KeyPreview = $true
$form.Add_KeyDown({ if ($_.KeyCode -eq 'F7') { $status.Text = 'F7 pressed' } })
[Windows.Forms.Application]::Run($form)
