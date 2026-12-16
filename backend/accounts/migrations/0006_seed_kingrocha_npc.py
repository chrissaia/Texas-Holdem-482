from django.contrib.auth.hashers import make_password
from django.db import migrations


def create_kingrocha_npc(apps, schema_editor):
    User = apps.get_model("accounts", "User")
    users = User.objects.using(schema_editor.connection.alias)
    if users.filter(username__iexact="kingrocha").exists():
        return
    users.create(
        username="kingrocha",
        first_name="Kingrocha",
        password=make_password(None),
        is_active=False,
        is_bot=True,
    )


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0005_merge_bot_and_disclaimer"),
    ]

    operations = [
        migrations.RunPython(create_kingrocha_npc, migrations.RunPython.noop),
    ]
