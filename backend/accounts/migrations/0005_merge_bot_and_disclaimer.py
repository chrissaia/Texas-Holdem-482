from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0004_user_disclaimer_accepted_at"),
        ("accounts", "0004_user_is_bot_user_accounts_bot_user_inactive"),
    ]

    operations = []
