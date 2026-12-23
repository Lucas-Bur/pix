# Deployment

The release pipeline builds a container image and pushes it to the registry.

## Roll back a release

Point the load balancer at the previous image, then restart the pods. The database stays unchanged.
