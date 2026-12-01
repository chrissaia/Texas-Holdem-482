from django.conf import settings
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        ("tables", "0006_tableseat_is_sitting_out_and_more"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name="SeatCashOut",
            fields=[
                ("seat_id", models.PositiveBigIntegerField(primary_key=True, serialize=False)),
                ("chips_returned", models.PositiveBigIntegerField(default=None, null=True)),
                ("is_practice", models.BooleanField(default=False)),
                ("table", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, to="tables.pokertable")),
                ("user", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, to=settings.AUTH_USER_MODEL)),
            ],
        ),
    ]
