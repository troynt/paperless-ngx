from django.db import migrations
from django.db import models


class Migration(migrations.Migration):
    dependencies = [
        ("documents", "0036_workflow_batch_actions"),
    ]

    operations = [
        # Existing rows may already be queued. Never assume they were lost.
        migrations.AddField(
            model_name="workflowbatchaction",
            name="dispatch_confirmed",
            field=models.BooleanField(default=True),
            preserve_default=False,
        ),
    ]
